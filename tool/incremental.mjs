import { buildRecord } from "./build-record.mjs"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, delimiter, dirname, join, relative, resolve } from "node:path"
import { createInterface } from "node:readline"
import ts from "typescript"
import { compilerClasspath, compilerFlags, hmrProperties, javaArgs, jsBackend, jsBackendProperties } from "../lib/kotlin.js"
import { provision, provisionLibraries } from "../lib/toolchain.js"
import { projectApi } from "./api.mjs"
import { kotlinText, mapVirtualError, materializeVirtualSources } from "./virtual-sources.mjs"
import { checkTS, compileEnvironment, dependencyProject, fingerprint, exportSources, prepareInputs, publish } from "./compile.mjs"
import { pluginDir } from "./compiler.mjs"
import { publicModule } from "./declarations.mjs"
import { publicValues, linkValues, applyValues } from "./export-values.mjs"
import { valueLinks, declarationLinks, emitFiles, entryDeclarations, fileModule, indexSources, publicFile } from "./file-modules.mjs"
import { splitStdlib, sharedTypes, verifyImports } from "./stdlib.mjs"
import { componentBridge, componentRevision } from "./hmr.mjs"
import { ranges, updateText } from "./literals.mjs"
import { projectAt, importSources } from "./project.mjs"
import { inferenceHost } from "./service.mjs"
import { KspSession } from "./ksp.mjs"

const read = file => readFileSync(file, "utf8")
const decode = data => Buffer.from(data, "base64").toString()
const snapshot = (p,kotlin) => new Map(kotlin.map(f => [f, kotlinText(p,f).replace(/\r\n?/g, "\n")]))
const ms = start => Math.round(performance.now() - start)
function memberImpact(data, modules, output) {
  if (!data || !modules) return
  const rows = decode(data).split("\n").map(line=>line.split("\t"))
  if (rows.some(row=>row.length!==2)) return
  const values = key=>rows.filter(row=>row[0]===key).map(row=>row[1])
  const module = source=>modules.has(source) ? join(output,modules.get(source)) : undefined
  const provider = module(values("file")[0])
  const include = values("include").map(module)
  const exclude = values("exclude").map(module)
  if (!provider || !include.every(Boolean) || !exclude.every(Boolean)) return
  return {owner:values("owner")[0],changed:values("changed"),affected:values("affected"),provider,include,exclude}
}
function scriptKey(files) {
  const hash = createHash("sha256")
  for (const f of files) hash.update(f).update("\0").update(readFileSync(f)).update("\0")
  return hash.digest("hex")
}

// No listening JVM server. The sole client is this worker, over private pipes.
function daemon(s, files, runner, plugin) {
  const { p, tools, work, service } = s
  const bindings = s.api.files
  const generated = files.slice(bindings.length+s.kotlin.length)
  const flags = compilerFlags(tools)
  const cp = compilerClasspath(tools,plugin)
  const classpath = [...cp,s.backend,runner]
  const child = spawn(tools.java, javaArgs(work, ["--enable-native-access=ALL-UNNAMED", "-Xmx2g", "-XX:+DisableExplicitGC",
    "-XX:ActiveProcessorCount=4", ...(s.quickHost ? ["-XX:TieredStopAtLevel=1"] : []),
    "-Dkjs.componentIndex=" + join(work, "classes.tsv"),
    ...(s.unknownProcessor && !s.processing?.stats.isolating ? ["-Dkjs.unknownProcessor=true"] : []),
    ...(p.perFile && process.env.KJS_RESIDENT_IR === "0" ? ["-Dkjs.fileIndex=" + join(work,"modules.tsv")] : []),
    ...(tools.sharedStdlib ? ["-Dkjs.stdlibLayout=" + tools.sharedStdlib.layout] : []),
    "-Dkjs.linkModule="+p.module, ...jsBackendProperties(tools),
    ...hmrProperties(tools.hmr),
    "-Dkjs.textSlots=" + join(work, "slots.tsv"), "-cp", classpath.join(delimiter),
    "dev.kjs.dev.IncrementalKt", work, p.module, tools.classpath.join(delimiter),
    [plugin, ...tools.plugins].join(delimiter),
    ...[flags.common, flags.frontend, flags.link].flatMap(a => [String(a.length), ...a]), ...files],tools.java),
  { env: { ...process.env, KJS_SOCKET: service.endpoint, KJS_FIR_BINDINGS:join(work,"fir-bindings"), KJS_EXPORT_SOURCES: join(work,"export-sources"), KJS_PUBLIC_INDEX: join(work,"exports.json") }, stdio: "pipe" })
  let stderr = ""
  child.stderr.on("data", buf => { stderr = (stderr + buf).slice(-16384) })
  child.on("error", err => { stderr += err.message })
  child.stdin.on("error", err => { stderr += err.message })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  return {
    async run(focus,kotlin) {
      if (kotlin!==s.kotlin) exportSources(work,kotlin)
      const args = [Buffer.from(focus ?? "").toString("base64")]
      if (p.perFile) args.push(Buffer.from([...bindings,...kotlin,...(s.processing ? s.generated : generated)].join("\0")).toString("base64"))
      child.stdin.write("build\t"+args.join("\t")+"\n")
      for (;;) {
        const result = await lines.next()
        if (result.done) throw new Error("Kotlin compiler process exited\n" + stderr)
        if (!result.value.startsWith("KJS\t")) continue
        const [, status, front, link, incremental, dirty, log, backend, modules, symbols, stages, reason,
          fir, sources, libraries, phases, emitted, abi, imports, added, removed, deleted, impact] = result.value.split("\t")
        if (status === "reset") {
          console.log("[kjs] rebuilding " + p.name + " — " + (front ? decode(front) : "compiler reset"))
          return {reset:true,clean:link==="clean"}
        }
        if (status === "error") {
          const error = decode(front)
          const failure = new Error(error)
          const [,,,file,line,column,endLine,endColumn,message] = result.value.split("\t")
          if (file && message) failure.location = {file:decode(file),line:+line,column:+column,
            endLine:+endLine,endColumn:+endColumn,message:decode(message)}
          failure.diagnostic = (!!failure.location || /\.kt:\d+:\d+: error:/.test(error)) && !error.includes("exception:")
          throw failure
        }
        if (status !== "ok") throw new Error("Invalid compiler response")
        if (log) console.warn(decode(log))
        const outputs = emitted ? decode(emitted).split("\0") : []
        return { mode: incremental === "true" ? "incremental" : "cold", front: +front, link: +link,
          fir, sources: +sources, libraries: +libraries, phases: phases ? phases.split(",").map(Number) : [],
          backend, modules: +modules, symbols: +symbols, stages: stages ? stages.split(",").map(Number) : [],
          reason: reason ? decode(reason) : "", emitted: outputs[0], outputs,
          abi: abi ? decode(abi).split("\0") : [], imports: imports==="true",
          added:added ? decode(added).split("\0") : [], removed:removed ? decode(removed).split("\0") : [],
          deleted:deleted ? decode(deleted).split("\0") : [],
          member:memberImpact(impact,s.modules,p.output),
          files: dirty ? decode(dirty).split("\0") : [] }
      }
    },
    async close() {
      if (child.exitCode != null || child.signalCode != null) return
      const closed = once(child, "close").catch(() => {})
      child.stdin.end()
      const timeout = setTimeout(() => child.kill(), 3000)
      try { await closed } finally { clearTimeout(timeout) }
    },
  }
}

async function initialize(s, reuse, inference) {
  const { p, api, kotlin, work } = s
  const tools = s.tools = await provision(p.tools)
  s.backend = await jsBackend(tools)
  const runner = await pluginDir(tools, true)
  const plugin = await pluginDir(tools)
  s.unknownProcessor=p.tools.packages.some(pkg=>pkg.processors.length && !pkg.hmr)
  if (p.perFile && s.unknownProcessor && !tools.hmr) {
    s.processing=new KspSession(p,work,tools)
    reuse=false
  }
  const generated = prepareInputs(p, api, tools, work, reuse, kotlin, s.processing)
  s.generated=generated
  s.bridge = tools.hmr ? componentBridge(generated, work, tools.hmr, true, p.perFile) : {entries:[]}
  const files = [...api.files, ...kotlin, ...generated]
  if (s.bridge.source) files.push(s.bridge.source)
  if (s.bridge.literals) files.push(s.bridge.literals)
  s.service = await inference.open(api.header, api.base, api.context)
  s.compiler = daemon(s, files, runner, plugin)
  console.log(`[kjs] ${kotlin.length} Kotlin, ${generated.length} KSP${reuse ? " (reused)" : ""}, incremental JVM ready`)
}

function mergeIndex(s, stats, input) {
  const classes = s.bridge.source && stats.files.length ? ranges(read(join(s.work, "classes.tsv"))) : new Map()
  const slots = s.bridge.source && stats.files.length ? ranges(read(join(s.work, "slots.tsv"))) : new Map()
  const previous = s.compiled
  if (previous) {
    for (const file of s.kotlin) {
      if (classes.has(file)) continue
      if (previous.sources.get(file) !== input.get(file) && previous.classes.get(file)?.length) {
        throw new Error("Incomplete component index for " + file)
      }
      classes.set(file, previous.classes.get(file) ?? [])
      slots.set(file, previous.slots.get(file) ?? [])
    }
  }
  if (stats.mode === "incremental") {
    stats.sourcePaths = stats.files
    stats.files = stats.files.map(file => basename(file))
  }
  return { sources: input, classes, slots }
}

// With DCE off the JS linker emits declarations for dependencies as well.
// Suppress unused stdlib helpers which the application's ESM does not export.
export function developmentTypes(raw, linked) {
  const types = raw.replace(/^export declare function __kjs(?:Components|SetText)\(.*\): .*\n?/gm, "")
  const helpers = /^(?:Kt(?:Mutable)?(?:Set|List|Map)|Pair)$/
  const file = ts.createSourceFile("module.d.mts", types, ts.ScriptTarget.Latest)
  const [application, stdlib] = [[], []]
  for (const stmt of file.statements) {
    const name = stmt.name?.text
    const section = name && helpers.test(name) ? stdlib : application
    section.push(stmt.getFullText(file))
  }
  if (!stdlib.length) return types
  const remaining = application.join("")
  const start = linked.lastIndexOf("//region block: exports")
  if (start === -1) return types
  const exports = linked.slice(start)
  if (/\b(?:Kt(?:Mutable)?(?:Set|List|Map)|Pair)\b/.test(remaining + exports)) return types
  return remaining + types.slice(file.statements.end)
}

function checkExports(s, pending, staged, outputs) {
  const {p} = s
  // Check the proposed declaration graph before publishing any JS. Keep
  // the compiler's uncommitted outputs for a TS-only repair or a Kotlin undo.
  const paths = new Set(readdirSync(p.output,{recursive:true}).map(path=>join(p.output,path)))
  for (const path of pending.keys()) paths.add(path)
  for (const from of paths) {
    if (!/\.(d\.mts|d\.kt\.ts)$/.test(from) || pending.get(from)===null) continue
    const dest=join(staged,relative(p.output,from))
    mkdirSync(dirname(dest),{recursive:true})
    if (pending.has(from)) writeFileSync(dest,pending.get(from))
    else cpSync(from,dest)
  }
  try { checkTS(p,s.scripts,join(staged,basename(p.types)),s.api,s.tsCheck) }
  catch (error) {
    s.held = outputs
    error.diagnostic = true
    throw error
  }
}

function commitFiles(s, key, revision, stats, timestamp) {
  const { p, work } = s
  const split = join(work, "out")
  const runtime = s.tools.sharedStdlib
  // The source-to-value relation changes on a new factory or signature.
  // Never republish old links after that change. A literal-only patch does
  // not change the generated source contract.
  const values=stats.mode==="text" && s.values ? s.values : publicValues(s.api,[...s.kotlin,...s.generated])
  const sameValues=JSON.stringify(values)===JSON.stringify(s.values)
  const previous = sameValues ? s.fileRevision : undefined
  if (previous && revision && (stats.mode === "text" || stats.backend === "resident" || stats.backend === "rebase" && stats.emitted)) {
    const changed = Object.keys(revision.components).filter(name =>
      previous.components[name]?.hash !== revision.components[name].hash)
    const paths = new Set(changed.map(name=>s.modules.get(resolve(p.root,revision.components[name].file))))
    const outputs = [...new Set([...(s.held ?? []),...(stats.deleted ?? []),...(stats.mode === "text" ? paths : stats.outputs)])]
    const layout = !!(stats.added?.length || stats.removed?.length || stats.deleted?.length || s.held ||
      outputs.some(path=>path && !existsSync(join(p.output,path))))
    // Only publish a complete group. A rechecked caller can emit identical
    // bytes, and a clean Kotlin file can require a new JS export.
    if (outputs.length && outputs.every(path=>path && path.endsWith(".mjs") && !path.split("/").includes("..")) &&
        [...paths].every(path=>outputs.includes(path))) {
      const pending = new Map()
      let link
      for (const path of outputs) {
        const dst = join(p.output,path)
        if (!existsSync(join(split,path))) {
          s.templates.delete(path)
          for (const artifact of [dst,dst+".map",dst.slice(0,-4)+".d.mts"])
            if (existsSync(artifact)) pending.set(artifact,null)
          continue
        }
        const patch = stats.mode === "text" && s.templates.get(path)
        let code = patch ? patch(revision.text) : fileModule(path,read(join(split,path)),{
          runtime,names:s.runtimeNames,text:revision.text,templates:s.templates
        })
        if (path.endsWith(".export.mjs")) {
          const types=path.slice(0,-4)+".d.mts"
          link ??= declarationLinks(split,runtime,(file,content)=>{
            const dest=join(p.output,file)
            if (!existsSync(dest) || read(dest)!==content) pending.set(dest,content)
          })
          const result=publicFile(path,code,read(join(split,types)),s.exports,s.api.context.libraries,runtime,link,s.valueLinks)
          code=result.js
          const dest=join(p.output,types)
          if (!existsSync(dest) || read(dest)!==result.types) pending.set(dest,result.types)
        }
        if (!existsSync(dst) || read(dst)!==code) pending.set(dst,code)
        const map = join(split,path+".map")
        if (stats.emitted && existsSync(map) && (!existsSync(dst+".map") || read(map)!==read(dst+".map")))
          pending.set(dst+".map",read(map))
      }
      let modules
      if (layout) {
        modules=indexSources(work,p.output,p.root,s.kotlin,s.privateFiles,pending)
        if (pending.has(p.js)) {
          const types=entryDeclarations(p.output,basename(p.js),pending.get(p.js),pending)
          if (read(p.types)!==types) pending.set(p.types,types)
        }
      }
      const changedModules = [...pending.keys()].filter(path=>path.endsWith(".mjs") && pending.get(path)!==null)
      const removedModules = [...pending.keys()].filter(path=>path.endsWith(".mjs") && pending.get(path)===null)
      const staged = mkdtempSync(join(work,"pending-"))
      const saved = []
      try {
        if (s.checkScripts || s.held || [...pending.keys()].some(path=>/\.(d\.mts|d\.kt\.ts)$/.test(path)))
          checkExports(s,pending,staged,outputs)
        // Publish generated sources inside the same rollback group as their
        // JS. A failed processor or diagnostic leaves the previous tree intact.
        if (s.processing) {
          for (const path of s.retired ?? []) pending.set(join(p.output,relative(work,path)),null)
          for (const path of s.generated) {
            const dst=join(p.output,relative(work,path))
            const text=read(path)
            if (!existsSync(dst) || read(dst)!==text) pending.set(dst,text)
          }
        }
        const items = [...pending].map(([path,contents],i)=>{
          const tmp = join(staged,String(i))
          if (contents!==null) writeFileSync(tmp,contents)
          return {path,tmp,remove:contents===null}
        })
        for (const {path,tmp,remove} of items) {
          mkdirSync(dirname(path),{recursive:true})
          const backup = existsSync(path) && tmp+".old"
          if (backup) cpSync(path,backup)
          if (remove) rmSync(path,{force:true})
          else renameSync(tmp,path)
          saved.push({path,backup})
        }
      } catch (error) {
        for (const {path,backup} of saved.reverse()) {
          if (backup) renameSync(backup,path)
          else rmSync(path,{force:true})
        }
        throw error
      } finally { rmSync(staged,{recursive:true,force:true}) }
      const relocated=Object.fromEntries(Object.entries(revision.components)
        .filter(([name,component])=>previous.components[name]?.file!==component.file)
        .map(([name,component])=>[name,component.file]))
      if (s.held && stats.mode==="text") stats.mode="typescript"
      s.key = key
      if (modules) s.modules=modules
      s.held = undefined
      s.checkScripts = false
      s.fileRevision = revision
      return {changed:pending.size>0,js:p.js,types:p.types,stats,changedModules,removedModules,layout,relocated,
        update:{path:changedModules[0],changed,timestamp,mode:stats.mode}}
    }
  }
  const next = mkdtempSync(join(work,"publish-"))
  const rollback = mkdtempSync(join(work,"rollback-"))
  try {
    const graph = {scope:revision?.scope,components:{}}
    const index = join(work,"exports.json")
    const data = existsSync(index) ? JSON.parse(read(index)) : null
    s.exports = data && {...data,types:data.types.map(tree=>({tree}))}
    s.templates = new Map()
    const additions=valueLinks(split,p.module,values)
    s.runtimeNames = emitFiles({additions,split,out:next,name:p.module,runtime,dev:true,templates:s.templates,text:revision?.text,
      index:s.exports,libraries:s.api.context.libraries})
    const factories = new Map(s.bridge.entries.map(e=>[e.name,e.factory]))
    s.privateFiles = new Set([s.bridge.source,...factories.values()])
    s.modules = indexSources(work,next,p.root,s.kotlin,s.privateFiles)
    const registry = s.modules.get(s.bridge.source)
    if (registry) graph.registry = join(p.output,registry.slice(0,-4)+".export.mjs")
    for (const [name,component] of Object.entries(revision?.components ?? {})) {
      const path = s.modules.get(resolve(p.root,component.file))
      const factory = s.modules.get(factories.get(name))
      if (path && factory) {
        graph.components[name] = {path:join(p.output,path),file:component.file,factory:join(p.output,factory)}
      }
    }
    checkTS(p,s.scripts,join(next,basename(p.types)),s.api,s.tsCheck = {})
    for (const dir of ["bindings","generated"]) if (existsSync(join(work,dir))) cpSync(join(work,dir),join(next,dir),{recursive:true})
    writeFileSync(join(next,"key"),key)
    publish(next,p.output,rollback)
    s.values=values
    s.valueLinks=additions
    s.held = undefined
    s.checkScripts = false
    s.fileRevision = revision
    s.key = key
    if (stats.mode !== "cold") stats.resync = true
    return {changed:true,js:p.js,types:p.types,stats,changedModules:[],graph}
  } finally {
    rmSync(next,{recursive:true,force:true})
    rmSync(rollback,{recursive:true,force:true})
  }
}

function commit(s, key, revision, stats, timestamp) {
  if (s.p.perFile) return commitFiles(s,key,revision,stats,timestamp)
  const { p, work } = s
  const js = basename(p.js)
  const out = join(work, "out")
  const appended = "\nexport const __kjsRevision = " + JSON.stringify(revision && {
    ...revision, timestamp, mode: stats.mode,
  }) + ";\n"
  const changedModules = []
  if (stats.mode === "text") {
    const temp = join(work, "pending.mjs")
    writeFileSync(temp, s.linked + appended)
    renameSync(temp, p.js)
    writeFileSync(join(p.output, "key"), key)
  } else {
    const next = mkdtempSync(join(work, "publish-"))
    const previous = mkdtempSync(join(work, "rollback-"))
    try {
      const runtime = s.tools.sharedStdlib
      if (runtime) verifyImports(runtime,out,s)
      for (const file of readdirSync(out)) {
        if (runtime && (file === splitStdlib+".map" || /^kotlin_stdlib_layout\.mjs(?:\.map)?$/.test(file))) continue
        if (file.endsWith(".map")) {
          cpSync(join(out, file), join(next, file))
          continue
        }
        if (!file.endsWith(".mjs") || file === js) continue
        // Keep the linker's private output intact. Every app and KLIB
        // import shares this stable binding, even across a resident rebase.
        const contents = runtime && file === splitStdlib
          ? Buffer.from("export * from "+JSON.stringify(runtime.name)+";\n")
          : readFileSync(join(out, file))
        const existing = join(p.output, file)
        if (!existsSync(existing) || !contents.equals(readFileSync(existing))) changedModules.push(existing)
        writeFileSync(join(next, file), contents)
      }
      const types = join(next, basename(p.types))
      const rawTypes = read(join(out, basename(p.types)))
      const raw = read(join(out, js))
      if (!s.exports && existsSync(join(work,"exports.json"))) {
        const index = JSON.parse(read(join(work,"exports.json")))
        s.exports = { ...index, types: index.types.map(tree => ({ tree })) }
      }
      const base = rawTypes === s.rawTypes ? s.baseTypes :
        developmentTypes(runtime ? sharedTypes(runtime,rawTypes,false) : rawTypes, raw)
      const values=publicValues(s.api,[...s.kotlin,...s.generated])
      const result=publicModule(raw, base, s.exports, s.api.context.libraries)
      const { js: linked, types: declaration } = applyValues(result,linkValues(values,new Map([[js,raw]]))?.get(js))
      writeFileSync(join(next, js), linked + appended)
      writeFileSync(types, declaration)
      if (s.declaration !== declaration) checkTS(p, s.scripts, types, s.api)
      for (const dir of ["bindings", "generated"]) cpSync(join(work, dir), join(next, dir), { recursive: true })
      writeFileSync(join(next, "key"), key)
      publish(next, p.output, previous)
      s.linked = linked
      s.rawTypes = rawTypes
      s.baseTypes = base
      s.declaration = declaration
    } finally {
      rmSync(previous, { recursive: true, force: true })
      rmSync(next, { recursive: true, force: true })
    }
  }
  s.key = key
  return { changed: true, js: p.js, types: p.types, changedModules, stats }
}

export function developmentCompiler(root, env, watch) {
  let state
  const inference = inferenceHost()
  async function dispose(s) {
    if (!s) return
    await s.compiler?.close()
    await s.service?.close()
    rmSync(s.work, { recursive: true, force: true })
  }
  async function close() {
    const previous = state
    state = null
    await dispose(previous)
  }

  // A syntax error can temporarily change the PSI declaration contract.
  // The JVM checks that contract before touching the resident state. Keep
  // the last good session until the replacement actually compiled.
  async function replace(previous,timestamp,startupCache) {
    state = null
    let result
    try { result = await build({force:true,timestamp,startupCache}) }
    catch (error) {
      await close()
      // A failed replacement cannot restore the previous source-to-output
      // cache once KSP has advanced it. The published files are still valid.
      if (previous.processing?.pending) await dispose(previous)
      else state = previous
      throw error
    }
    await dispose(previous)
    return result
  }

  let resolvedAliases
  async function build({ force = false, timestamp, aliases, recheck = false, startupCache = false, warmKey } = {}) {
    if (aliases !== undefined) resolvedAliases = aliases
    const start = performance.now()
    const p = projectAt(root, { dev: true, env, aliases:resolvedAliases })
    p.watch=watch
    for (const dep of p.dependencies) await compileEnvironment(dependencyProject(dep),false,watch)
    if (!p.hmr) return compileEnvironment(p, force, watch)
    await provisionLibraries(p.tools)
    const scan = () => importSources(p,{allowEmpty:!!state && p.perFile})
    const { kotlin, scripts } = scan()
    const scriptsHash = scriptKey([...scripts,...p.imports.resources])
    let s = state
    const sameImports = s && s.p.api === p.api && s.p.imports.key === p.imports.key && !force
    const reuseApi = sameImports && !s.api.refs?.length && s.scriptsHash === scriptsHash
    const api = reuseApi ? s.api : projectApi(p, p.perFile && sameImports ? s.api : undefined,{watch})
    if (watch && reuseApi) {
      watch(api.inputs)
      watch(api.context.snapshotInputs)
    }
    const { key, shared } = fingerprint(p, kotlin, api)
    // 单模块宿主可在新会话启动时复用已校验的开发输出。多模块图、插件和自定义依赖仍走原流程。
    const quickHost = startupCache && !p.dependencies.length && !p.tools.packages.length &&
      !p.tools.libraries && !p.tools.ksp && !p.tools.coroutines && kotlin.length <= 8
    const hostKey = () => {
      const current = scan()
      return fingerprint(p, current.kotlin, api).key + scriptKey([...current.scripts, ...p.imports.resources, ...p.configInputs.filter(existsSync), join(import.meta.dirname, "build-record.mjs")])
    }
    if (warmKey && (!quickHost || warmKey !== hostKey())) return
    const record = quickHost ? buildRecord(join(p.cache, "host-" + p.name + ".sha256"), hostKey, () =>
      readdirSync(p.output, { recursive: true, withFileTypes: true }).filter(file => file.isFile())
        .map(file => join(file.parentPath, file.name)).sort()) : null
    if (record && !s && !force && !timestamp && !recheck && !warmKey && record.matches()) {
      checkTS(p, scripts, p.types, api)
      console.log("[kjs] 已验证宿主 JS、声明和类型输入，后台预热增量编译器")
      return { changed: false, js: p.js, types: p.types, localModules: p.imports.locals,
        graph: p.perFile ? { components: {} } : undefined,
        warmKey: hostKey(), stats: { mode: "snapshot", files: [], total: ms(start) } }
    }
    const input = snapshot(p,kotlin)
    const tree = s && JSON.stringify(kotlin) !== JSON.stringify(s.kotlin)
    if (s && (force || shared !== s.shared || (tree && !p.perFile))) {
      if (!force) return replace(s,timestamp,startupCache)
      await close()
      s = null
    }
    if (s && (s.scriptsHash !== scriptsHash || recheck)) {
      if (recheck) s.tsCheck={}
      // If both sides changed, the old .d.mts may be incompatible with the
      // new TS caller. Check them as a pair once K2 has produced the new ABI.
      s.checkScripts = p.perFile && (key !== s.key || !!s.held)
      if (!s.checkScripts) checkTS(p, scripts, p.types, api, s.tsCheck)
      // The unchanged shared fingerprint means the binding ABI still matches
      // the resident compiler. Retain its KLIB table and generated file paths.
      api.files = s.api.files
      api.context.libraries = s.api.context.libraries
      Object.assign(s, { scripts, scriptsHash, api })
    }
    // 用上一轮成功发布时的输入摘要核验磁盘上的整组产物，不能用本轮的新输入校验。
    const outputsIntact = () => !record || s.hostRecord?.matches()
    if (s?.key === key && !s.held && outputsIntact()) return { changed: false, js: p.js, types: p.types }
    if (s?.unknownProcessor && !s.processing?.stats.isolating) return replace(s,timestamp,startupCache)
    try {
      materializeVirtualSources(p)
      if (!s) {
        mkdirSync(p.cache, { recursive: true })
        s = state = { p, quickHost, kotlin, scripts, scriptsHash, shared, api, work: mkdtempSync(join(p.cache, "ic-")) }
        const stamp = join(p.output, "key")
        const reuse = !force && existsSync(stamp) && read(stamp) === key && existsSync(join(p.output, "generated"))
        await initialize(s, reuse, inference)
      } else if (s.processing) {
        s.processing.pending=true
        const modified=kotlin.filter(file=>input.get(file)!==s.published.get(file))
        const removed=[...s.published.keys()].filter(file=>!input.has(file))
        const generated=s.processing.run(kotlin,null,{modified,removed})
        if (!s.processing.stats.isolating) return replace(s,timestamp,startupCache)
        s.retired=s.generated.filter(file=>!generated.includes(file))
        s.generated=generated
      }
      let patch = !tree && !s.processing && s.canPatch && updateText(s.compiled, input)
      // Multiple pending files require a new coherent graph, not multiple
      // independent updates to a single component boundary.
      if (patch && p.perFile && !s.held && kotlin.filter(f=>s.published.get(f)!==input.get(f)).length > 1) patch = null
      let stats = { mode: "text", files: [], front: 0, link: 0 }
      if (!patch) {
        const changed = p.perFile && s.canPatch && s.published
          ? kotlin.filter(file=>input.get(file)!==s.published.get(file)) : []
        const focus = !tree && !s.processing && !s.held && changed.length === 1 ? changed[0] : undefined
        stats = await s.compiler.run(focus,kotlin)
        if (stats.reset) {
          if (!s.compiled) throw new Error("Incremental compiler could not initialize")
          if (stats.clean) return replace(s,timestamp,startupCache)
          await close()
          return build({ force: true, timestamp, startupCache })
        }
        const compiled = !tree && stats.emitted ? new Map(s.compiled.sources) : input
        if (stats.emitted) for (const file of stats.files) if (input.has(file)) compiled.set(file,input.get(file))
        s.kotlin = kotlin
        s.compiled = mergeIndex(s, stats, compiled)
        patch = updateText(s.compiled, input)
      }
      const revision = p.perFile && !s.bridge.entries.length ? {shared,components:{}} :
        componentRevision(p, s.bridge.entries, kotlin, patch.index, shared)
      s.canPatch = !!revision
      if (revision && Object.keys(patch.values).length) revision.text = patch.values
      const latest = scan()
      if (fingerprint(p, latest.kotlin, api).key !== key || scriptKey([...latest.scripts,...p.imports.resources]) !== scriptsHash) {
        throw new Error("Sources changed during compilation")
      }
      // JVM 编译期间旧产物也可能被改动。此时从私有输出完整发布，避免把缺件写入新记录。
      if (s.fileRevision && !outputsIntact()) s.fileRevision = undefined
      const result = commit(s, key, revision, stats, timestamp)
      record?.publish()
      s.hostRecord = record
      if (stats.mode==="cold" && s.service.snapshots) stats.snapshots=s.service.snapshots
      if (s.processing) {
        s.processing.pending=false
        stats.ksp=s.processing.stats
      }
      result.localModules = p.imports.locals
      if (p.perFile) s.published = input
      stats.total = ms(start)
      if (stats.fir && stats.fir !== "standard") {
        const reused = stats.sources - stats.files.length
        const times = stats.phases.length ? `, view/resolve/convert/serialize ${stats.phases.join("/")} ms` : ""
        console.log(`[kjs] FIR ${stats.fir} (${reused}/${stats.sources} files reused, ${stats.libraries} library sessions${times})`)
      }
      if (stats.backend) {
        const details = stats.backend === "resident" ? `read/lower/emit ${stats.stages.join("/")} ms` :
          `${stats.modules} modules, ${stats.symbols} symbols${stats.reason ? ", " + stats.reason : ""}`
        console.log(`[kjs] IR ${stats.backend} (${details})`)
      }
      if (stats.added?.length || stats.removed?.length) {
        const paths = [...stats.removed.map(f=>"-"+relative(p.root,f)),...stats.added.map(f=>"+"+relative(p.root,f))]
        console.log("[kjs] sources "+paths.join(", "))
      }
      if (stats.abi?.length || stats.imports || stats.outputs?.length>1 || stats.removed?.length || stats.added?.length) {
        const symbols = stats.abi.map(n=>n.replace(/^\./,""))
        const writes = [...result.changedModules.map(m=>basename(m)),...(result.removedModules??[]).map(m=>"-"+basename(m))]
        const label = symbols.length ? "ABI "+symbols.join(", ") : stats.imports ? "imports" : "link"
        console.log("[kjs] "+label+" → "+(stats.files.join(", ")||"no Kotlin")+" → "+(writes.join(", ")||"JS unchanged"))
      }
      const detail = stats.mode === "text" ? "IR text slots" : stats.mode === "typescript" ? "TS recheck" :
        `KLIB ${stats.front} ms, link ${stats.link} ms, ${stats.mode === "cold" ? stats.files.length + " files" : stats.files.join(", ") || "no Kotlin"}`
      console.log(`[kjs] ${stats.mode} ${stats.total} ms (${detail})`)
      return result
    } catch (error) {
      // A normal diagnostic can be fixed in the same JVM. Never reuse a
      // partially initialized compiler or a crashed linker.
      if (warmKey || !s?.compiled || s.processing || !error.diagnostic) await close()
      throw mapVirtualError(p,error)
    }
  }
  return { build, async close() {
    try { await close() } finally { await inference.close() }
  } }
}
