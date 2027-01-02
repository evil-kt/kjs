import { createHash } from "node:crypto"
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, sep, isAbsolute } from "node:path"
import ts from "typescript"
import { checkDiagnostics } from "../lib/bindings.js"
import { inspectLibrary } from "../lib/packages.js"
import { provision, provisionLibraries } from "../lib/toolchain.js"
import { runtimeLock } from "../lib/runtime-packages.js"
import { nativeKey } from "../lib/native-stdlib.js"
import { kotlinPackage } from "./imports.mjs"
import { projectApi } from "./api.mjs"
import { mapVirtualError, materializeVirtualSources } from "./virtual-sources.mjs"
import { typeContext } from "./typescript.mjs"
import { compileWithInference } from "./compiler.mjs"
import { kmrJar } from "./kmr.mjs"
import { projectionLibraries } from "./klib.mjs"
import { processKotlin } from "./ksp.mjs"
import { componentBridge, componentRevision } from "./hmr.mjs"
import { environmentsAt, environmentKey, selectProject, sources, importSources, isGenerated } from "./project.mjs"

export function checkTS(project, scripts, types, api, cache) {
  if (!scripts.length) return
  const { options: opts, roots } = typeContext(project)
  // A sibling environment may not have run yet on the first Vite build.
  // Honor its explicit tsc mapping. Always override this environment below.
  const paths = Object.fromEntries(Object.entries(project.tsModules).map(([k, v]) =>
    [k, opts.paths?.[k] ?? [v]]))
  // Check against this build's freshly staged declarations. Never resolve a
  // removed .kt export through a stale dev, production or IDE rootDirs entry.
  const direct = project.perFile && {
    allowArbitraryExtensions: true,
    rootDirs: [project.root,join(dirname(types),"kt"), ...(opts.rootDirs ?? []).filter(dir =>
      dir !== project.root && !dir.startsWith(join(project.root,".kjs")+sep) && !dir.startsWith(join(project.root,".kjs-idea")+sep))]
  }
  const options = { ...opts, rootDir: project.root, noEmit: false, declaration: true,
    ...direct,
    emitDeclarationOnly: true, noEmitOnError: true, outDir: join(project.cache, "types"),
    paths: { ...opts.paths, ...paths, "virtual:kotlin": [types], ["virtual:kotlin/" + project.name]: [types] } }
  const host = ts.createCompilerHost(options)
  const old = cache?.program
  const load = host.getSourceFile
  if (old) {
    // Keep one previous Program in the Vite worker. Reuse parsed files by
    // actual content, including the generated per-source declarations.
    host.getSourceFile = (path,language,onError,fresh) => {
      const file = !fresh && old.getSourceFile(path)
      if (file && file.text === host.readFile(path) &&
          file.impliedNodeFormat === language.impliedNodeFormat) return file
      return load(path,language,onError,fresh)
    }
  }
  const program = ts.createProgram([...new Set([...scripts,...roots])],options,host,old)
  host.getSourceFile = load
  if (project.watch) project.watch(program.getSourceFiles().filter(f=>!program.isSourceFileDefaultLibrary(f) &&
    !isGenerated(project,f.fileName)).map(f=>f.fileName))
  const related=(api.refs ?? []).map(d=>d.source+" ↔ "+d.file+":"+d.line+":"+d.column+" ("+d.fqn+")")
  const details=related.length ? "\n"+[...new Set(related)].join("\n") : ""
  checkDiagnostics("TypeScript check failed"+details, ts.getPreEmitDiagnostics(program))
  const cycles = new Map(api.cycles)
  if (api.cycle) cycles.set(project.api,api.declaration)
  for (const [source,header] of cycles) {
    let final
    const result = program.emit(program.getSourceFile(source), (path, data) => {
      if (/\.d\.m?ts$/.test(path)) final = data
    }, undefined, true)
    checkDiagnostics("TS declaration check failed", result.diagnostics)
    if (!final || final.trim() !== header.trim()) throw new Error("TS API changed after resolving Kotlin: "+source+details+"\nBefore linking:\n"+header+"\nAfter linking:\n"+final)
  }
  if (cache) cache.program = program
}

export function fingerprint(project, kotlin, api) {
  const hash = createHash("sha256")
  const add = data => hash.update(data).update("\0")
  add(api.header)
  add(project.standalone ? "standalone" : "vite")
  add(project.imports?.key ?? "")
  add(JSON.stringify(api.context.declarations ?? {}))
  add(JSON.stringify(api.context.aliases ?? {}))
  add(api.kotlin)
  add(api.ambient ?? "")
  add(JSON.stringify([...api.npm]))
  if (api.bindingSources) add(JSON.stringify([api.bindingSources,api.context.bindings]))
  // A warm build may reuse the API without having called typeContext on
  // this project object yet, especially when there is no tsconfig.json.
  add(environmentKey(project))
  add(JSON.stringify(typeContext(project).options))
  add(nativeKey)
  for (const file of Object.values(project.imports?.sidecars ?? {})) add(readFileSync(file))
  for (const file of new Set([project.manifest, ...api.inputs, ...project.platform.sources, ...project.watches.filter(file=>file.endsWith(".jar")), ...project.tools.moduleLibraries,
    ...project.tools.platformLibraries.map(lib=>lib.path), ...project.tools.packages.flatMap(pkg=>pkg.libraries.map(lib=>lib.path)),
    ...typeContext(project).snapshotInputs.filter(file=>!project.configInputs.includes(file))])) {
    add(file)
    const dep=api.dependencyTypes?.get(file)
    if (dep && existsSync(file)) {
      const text=readFileSync(file,"utf8")
      // An edit racing with compilation invalidates the old snapshot even
      // if no second checker has produced a declaration for it yet.
      if (text===dep.text) { add("TS declaration"); add(dep.types) }
      else { add("TS source changed"); add(text) }
    }
    else if (existsSync(file)) add(file.endsWith(".klib")?inspectLibrary(file).sha256:readFileSync(file))
    else add("<missing>")
  }
  for (const file of ["toolchain.lock.json", "package.json", "lib/kotlin.js", "lib/toolchain.js", "lib/packages.js", "tool/compiler.mjs",
    "tool/kmr.mjs", kmrJar, "compiler/cli/KmrCapture.kt",
    "tool/infer.mjs", "tool/service.mjs", "tool/snapshots.mjs", "tool/type-ir.mjs", "tool/declaration-facts.mjs", "tool/type-wire.mjs", "tool/ksp.mjs", "tool/api.mjs", "tool/compile.mjs",
    "tool/config.mjs", "tool/project.mjs", "tool/imports.mjs", "tool/symbols.mjs", "tool/origin.mjs", "tool/bindings.mjs", "tool/typescript.mjs", "tool/JsSignature.kt", "tool/annotations/Annotations.kt", "tool/Promise.kt", "tool/Interop.kt",
    "compiler/backend/Backend.kt","compiler/backend/JsPipeline.kt","compiler/backend/JsDriver.kt","compiler/backend/JsDriver24.kt",
    "compiler/backend/JsEntry.kt","compiler/backend/InlineValues.kt","compiler/backend/CoroutineInterop.kt","compiler/backend/RuntimeCalls.kt",
    "compiler/cli/Standalone.kt","compiler/cli/ImportPhase.kt","compiler/cli/CompilerMessages.kt",
    "compiler/cli/LightTree24.kt","compiler/cli/LightTree25.kt",
    "compiler/cli/Frontend.kt", "tool/klib.mjs", "tool/declarations.mjs", "tool/export-values.mjs", "tool/stdlib.mjs",
    ...readdirSync(new URL("../compiler/fir/", import.meta.url)).filter(f => f.endsWith(".kt")).sort().map(f => "compiler/fir/" + f),
    "lib/runtime-packages.js",
    ...(runtimeLock ? ["lib/runtime.lock.json"] : project.tools.coroutines ? ["packages/coroutines/artifacts.lock.json","packages/coroutines/src/Streams.kt","packages/coroutines/src/Tasks.kt"] : []),
    "tool/hmr.mjs", "tool/file-modules.mjs", ...(project.hmr ?
      ["compiler/dev/Incremental.kt", "compiler/dev/Resident.kt", "compiler/dev/FirWorkspace.kt", "compiler/dev/Contract.kt",
        "compiler/dev/FileEmitter.kt", "compiler/dev/SourceAbi.kt", "compiler/dev/MemberHmr.kt", "tool/incremental.mjs", "tool/literals.mjs"] : [])]) {
    add(readFileSync(new URL("../" + file, import.meta.url)))
  }
  const shared = hash.copy().digest("hex")
  for (const file of kotlin) {
    add(relative(project.root, file))
    add(project.virtualSources?.get(file)?.kotlin ?? readFileSync(file))
  }
  return { key: hash.digest("hex"), shared }
}

// 防病毒扫描或浏览器读取刚生成的文件时，Windows 会暂时阻止目录更名。
function publishDirectory(from, to) {
  for (let attempt = 0; ; attempt++) {
    try {
      return renameSync(from, to)
    } catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt >= 8) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1))
    }
  }
}

export function publish(next, dest, work) {
  const previous = join(work, "previous")
  if (existsSync(dest)) publishDirectory(dest, previous)
  try { publishDirectory(next, dest) }
  catch (error) {
    if (existsSync(previous)) publishDirectory(previous, dest)
    throw error
  }
}

// Only hand-written sources belong to the public JS entry point. Paths stay
// in the private staging directory, including for the resident compiler.
export function exportSources(work, kotlin) {
  writeFileSync(join(work,"export-sources"),kotlin.join("\0"))
}

// The shipped factories have binary @JsSignature annotations. Prime their
// exact contracts with the other signatures before K2 starts resolving
// nested calls. A local declaration of the same name cannot select a rule
// unless it carries that exact signature.
let builtinContracts
function builtinHints() {
  if (!builtinContracts) {
    const text = readFileSync(join(import.meta.dirname,"JsSignature.kt"),"utf8")
    builtinContracts = [...text.matchAll(/@JsSignature\("([^"\n]+)"\)\s+fun\s+(?:<[^>]*>\s+)?(\w+)\(/g)]
      .map(([,signature,name])=>({signature,pattern:new RegExp("\\b"+name+"\\b")}))
  }
  return builtinContracts
}

export function prepareInputs(p, api, tools, work, reuse = false, kotlin = sources(p).kotlin, processing) {
  const gen = join(work, "bindings")
  mkdirSync(gen)
  api.files = []
  function binding(name, text) {
    const path = join(gen, name + ".kt")
    writeFileSync(path, text)
    api.files.push(path)
  }
  if (p.api) binding("Local", api.kotlin)
  if (tools.projection && tools.includeStdlib) {
    const libraries = projectionLibraries(tools.libraries)
    if (["library","application"].includes(p.kind)) exportSources(work,kotlin)
    // Optional warm-up hints only. The FIR symbol and its exact constant are
    // authoritative, including aliased annotations and unsaved editor text.
    const hints = new Set()
    for (const f of kotlin) {
      const source = readFileSync(f, "utf8")
      for (const {signature,pattern} of builtinHints()) {
        if (hints.size < 64 && pattern.test(source)) hints.add(signature)
      }
      for (const match of source.matchAll(/@(?:dev\.kjs\.)?JsSignature\s*\(\s*(?:"""([\s\S]*?)"""|"([^"\\\n]*)")\s*\)/g)) {
        const text = match[1] ?? match[2]
        if (text.length <= 16384 && hints.size < 64) hints.add(text.replaceAll("\r\n", "\n"))
      }
    }
    api.context = { ...api.context, contracts: [...hints], projectionModule: p.module, libraries }
    // Kotlin-only modules can also ask the TS service to resolve a signature.
    api.empty = false
  }
  if (api.ambient) binding("Globals", api.ambient)
  api.bindingSources?.forEach((body,i)=>binding("Plugin_"+i,body))
  for (const [alias, body] of api.npm) binding("Npm_" + alias, body)
  // KSP sees its usual source bindings. Only the FIR input gets a
  // classifier/companion pair and a private import of the real JS value.
  let components=[]
  if (tools.processors.length) {
    if (processing) components=processing.run(kotlin,gen)
    else if (!reuse) components=processKotlin(p.root, [...kotlin, gen], p.module, work, tools)
    else {
      const generated = join(work, "generated")
      cpSync(join(p.output, "generated"), generated, { recursive: true })
      components=readdirSync(generated, { recursive: true }).filter(f => f.endsWith(".kt")).map(f => join(generated, f))
    }
  }
  const packages=new Set([...kotlin,...components].map(file=>kotlinPackage(readFileSync(file,"utf8"))))
  const entries=[...[...packages].map(p=>"p "+p),
    ...Object.entries(api.typeNames ?? {}).map(([k,v])=>"t "+k+" "+v)]
  for (const [file,text] of api.firBindings ?? []) writeFileSync(join(gen,file),text)
  // A slash is legal inside a Kotlin package token but not inside the
  // leaf filename of a KLIB metadata fragment. Reuse the TS namespace.
  for (const route of p.imports?.entries ?? []) if (route.pkg.includes("/")) {
    const path=join(gen,"Npm_"+route.alias+".kt")
    if (!existsSync(path)) continue
    const name="dev.kjs.npm."+route.alias
    entries.push("a "+route.pkg+" "+name)
    writeFileSync(path,readFileSync(path,"utf8").replace("\npackage "+route.kotlin+"\n","\npackage "+name+"\n"))
  }
  writeFileSync(join(work,"fir-bindings"),entries.join("\n"))
  return components
}

async function emitLocalApi(p, out) {
  const { rolldown } = await import("rolldown")
  const entries = p.perFile && JSON.parse(readFileSync(join(out,"kt-modules.json"),"utf8"))
  // Bundle the local modules as one graph. Sibling imports must not duplicate
  // a stateful dependency. Keep the legacy single-entry filename unchanged.
  const input = p.imports.sidecars
  const multiple = Object.keys(input).length > 1
  const es = p.tools.compilerOptions.moduleKind === "es"
  const bundle = await rolldown({
    cwd: p.root, input, treeshake:false, preserveEntrySignatures:"strict",
    plugins: entries ? [{
      name:"kjs:local-api",
      resolveId(id,importer) {
        if (!importer || !id.startsWith(".") || !id.endsWith(".kt")) return
        const source = relative(p.root,join(dirname(importer),id)).split(sep).join("/")
        if (!Object.hasOwn(entries,source)) throw Error("No public Kotlin/JS module for "+id)
        return {id:"./"+entries[source],external:true}
      }
    }] : [],
    platform: p.platform.names.some(n => n === "node" || n === "bun") ? "node" : "browser",
    external: id => !id.startsWith(".") && !isAbsolute(id) && !id.startsWith("\0")
  })
  try {
    await bundle.write({ dir:out, entryFileNames:"[name]", format:es ? "es" : "cjs",
      chunkFileNames:p.module+".api-[hash]."+(es?"mjs":"cjs"),
      codeSplitting: multiple, sourcemap: p.tools.compilerOptions.sourceMap,
      paths: { "virtual:kotlin": "./" + basename(p.js), ["virtual:kotlin/" + p.name]: "./" + basename(p.js) } })
  } finally { await bundle.close() }
}

// Recompute from the tree instead of trusting paths read from a damaged index.
// The destination marker belongs to publication, not to the compiler output.
function inventory(dir, key) {
  const files = []
  function visit(base) {
    for (const name of readdirSync(join(dir,base)).sort()) {
      const path = join(base,name)
      const file = join(dir,path)
      const stat = lstatSync(file)
      if (stat.isDirectory()) visit(path)
      else if (!stat.isFile()) throw Error("Unexpected Kotlin cache entry: "+file)
      else if (!["artifacts.json","output-dir","key"].includes(path))
        files.push([path,createHash("sha256").update(readFileSync(file)).digest("hex")])
    }
  }
  visit("")
  return JSON.stringify({ key, files })+"\n"
}

function intact(dir, key) {
  try {
    return lstatSync(dir).isDirectory() && readFileSync(join(dir,"key"),"utf8") === key &&
      inventory(dir,key) === readFileSync(join(dir,"artifacts.json"),"utf8")
  } catch {
    return false
  }
}

function artifacts(p, changed, emit = true) {
  const linked = p.kind === "application" || p.kind === "library"
  const result = { name: p.name, changed, kind: p.kind, localModules:p.imports.locals, ...(p.kind === "check" ? {} : { klib: join(p.output, basename(p.klib)) }),
    ...(linked ? { js: p.js, ...(p.tools.compilerOptions.generateDts ? { types: p.types } : {}) } : {}) }
  if (emit && p.outputDir && p.kind !== "check") {
    mkdirSync(p.outputDir, { recursive: true })
    if (linked && p.perFile) {
      const exported = /\.(?:mjs|mjs\.map|d\.mts)$/
      for (const file of readdirSync(p.output,{recursive:true})) {
        if (!exported.test(file)) continue
        const from = join(p.output,file), to = join(p.outputDir,file)
        if (!existsSync(to) || !readFileSync(from).equals(readFileSync(to))) cpSync(from,to)
      }
      // An output directory can also contain user files. Retire only the
      // previous build's unchanged artifacts inside the same physical dir.
      const dest = realpathSync(p.outputDir)
      // A check or a failed multi-environment build may have advanced the
      // internal cache independently of the last published files.
      const receipt = join(p.cache,"published.json")
      let previous
      try { previous = JSON.parse(readFileSync(receipt,"utf8")) } catch { /* no reliable ownership */ }
      if (previous?.dest===dest && Array.isArray(previous.files)) {
        for (const row of previous.files) {
          if (!Array.isArray(row) || typeof row[0]!=="string") continue
          const [file,hash] = row
          const to = join(dest,file)
          if (!exported.test(file) || !to.startsWith(dest+sep) || existsSync(join(p.output,file))) continue
          if (existsSync(to) && realpathSync(to)===to && lstatSync(to).isFile() &&
              createHash("sha256").update(readFileSync(to)).digest("hex")===hash) rmSync(to)
        }
      }
      const files = JSON.parse(readFileSync(join(p.output,"artifacts.json"),"utf8")).files.filter(([file])=>exported.test(file))
      writeFileSync(receipt,JSON.stringify({dest,files}))
      if (p.config.output?.includeKlib) cpSync(result.klib,join(p.outputDir,basename(result.klib)))
      return result
    }
    const sidecars = readdirSync(p.output).filter(f=>f.startsWith(p.module+".") && /\.api(?:-[\w-]+)?\.[cm]js(?:\.map)?$/.test(f))
    for (const path of linked ? [result.js, result.types, result.js + ".map", ...sidecars.map(f=>join(p.output,f)),
      p.config.output?.includeKlib && result.klib] : [p.klib]) {
      if (path && existsSync(path)) cpSync(path, join(p.outputDir, basename(path)))
    }
  }
  return result
}

export async function compileProject(root, { force = false, dev = false, env, all = false, aliases, checkOnly = false, standalone } = {}, watch) {
  const graph = environmentsAt(root, { dev, aliases, standalone })
  const p = selectProject(graph, env)
  const results = []
  const targets = (all && !env ? graph : [...p.dependencies, p]).map(t=>t===p ? t : dependencyProject(t))
  for (const target of targets) {
    if (graph.length > 1) console.log("[kjs] Compiling " + target.name)
    results.push(await compileEnvironment(target, force, watch, false))
  }
  // Keep all external destinations intact until every selected module passed.
  if (!checkOnly) targets.forEach((target,i)=>{
    if (target.outputDir) artifacts(target,results[i].changed)
  })
  return { ...results.find(r => r.name === p.name), results }
}

// A dependent module always consumes a normal KLIB without any dev-only HMR bridge.
export function dependencyProject(p) {
  if (!p.hmr) return p
  const output = join(p.cache, "current")
  return { ...p, hmr: false, output, js: join(output, basename(p.js)), types: join(output, basename(p.types)) }
}

export async function compileEnvironment(p, force = false, watch, emit = true) {
  try {
    return await compileTarget(p,force,watch,emit)
  } catch (error) {
    // A custom host may provide its own declarations. Suggest a platform only
    // after the compiler has reported a missing fundamental type.
    const hint = !p.platform.names.includes("kotlin") &&
      /unresolved reference ['"`](?:Int|String|Boolean|Any|Unit|Double|Long|Array|List)['"`]|cannot access built-in declaration/i.test(error.message)
      ? 'Provide Kotlin built-ins or add "kotlin" to platform.'
      : /\bTS2318\b/.test(error.message)
        ? 'Provide the missing global declarations or add "es" to platform. Check tsconfig lib and noLib overrides.'
        : null
    if (hint) error.message += "\n[kjs] "+p.name+": "+hint+
      (p.config.platform?.includes("none") ? ' Replace "none" when selecting another platform.' : "")
    throw mapVirtualError(p,error)
  }
}

async function compileTarget(p, force, watch, emit) {
  p.watch = watch
  // JS bindings can import the standard library on the very first build.
  await provisionLibraries(p.tools)
  const { kotlin, scripts } = importSources(p)
  mkdirSync(p.cache, { recursive: true })
  const api = projectApi(p,undefined,{watch})
  const { key, shared } = fingerprint(p, kotlin, api)
  const stamp = join(p.output, "key")
  const linked = ["application", "library"].includes(p.kind)
  const sidecars = Object.keys(p.imports.sidecars)
  const needed = [stamp, ...(p.kind === "check" ? [] : [join(p.output, basename(p.klib))]),
    ...(linked ? [p.js, ...(p.perFile ? [join(p.output,"kt-modules.json")] : []),
      ...sidecars.map(f=>join(p.output,f)), ...(p.tools.compilerOptions.generateDts ? [p.types] : [])] : [])]
  if (!force && needed.every(file => existsSync(file)) && intact(p.output,key)) {
    if (!p.typesOnly) checkTS(p, scripts, p.types, api)
    console.log(p.typesOnly ? "[kjs] Kotlin declaration cache hit" : "[kjs] Kotlin cache hit, TS checked")
    return artifacts(p, false, emit)
  }
  const tools = await provision(p.tools)
  // Exported KLIBs may be packed into npm modules. Keep project and generated
  // source paths relative, without changing a caller's explicit prefix list.
  if (p.outputDir && (p.kind==="klib" || p.config.output?.includeKlib)) {
    const args=tools.compilerOptions.freeCompilerArgs ?? []
    if (!args.some(a=>a.split("=")[0]==="-Xklib-relative-path-base"))
      tools.compilerOptions={...tools.compilerOptions,freeCompilerArgs:[...args,"-Xklib-relative-path-base="+realpathSync(p.root)]}
  }
  const work = mkdtempSync(join(p.cache, "stage-"))
  const out = join(work, "output")
  try {
    const gen = join(work, "bindings")
    materializeVirtualSources(p)
    const components = prepareInputs(p, api, tools, work, false, kotlin)
    console.log(`[kjs] ${kotlin.length} Kotlin, ${components.length} KSP, ${api.files.length} JS bindings`)
    const bridge = p.hmr && tools.hmr ? componentBridge(components, work, tools.hmr) : null
    const componentIndex = bridge?.source ? join(work, "components.tsv") : undefined
    const inputs = [...kotlin, ...components]
    if (bridge?.source) inputs.push(bridge.source)
    await compileWithInference(api, inputs, p.module, work, out, { ...tools, tools, componentIndex, kind: p.kind, sidecars })
    const types = join(out, basename(p.types))
    if (linked && !existsSync(join(out, basename(p.js)))) throw new Error("Missing JS output for " + p.name)
    if (linked && tools.compilerOptions.generateDts && !existsSync(types)) writeFileSync(types, "export {}\n")
    // Keep the private bridge out of completions and the public TS contract.
    if (bridge?.source) {
      const declarations = readFileSync(types, "utf8")
      writeFileSync(types, declarations.replace(/^export declare function __kjsComponents\(\): .*\n?/m, ""))
    }
    if (!p.typesOnly) checkTS(p, scripts, types, api)
    if (linked && sidecars.length) await emitLocalApi(p, out)
    if (bridge) {
      if (fingerprint(p, kotlin, api).key !== key) throw new Error("Kotlin sources changed during compilation")
      const revision = componentIndex && existsSync(componentIndex)
        ? componentRevision(p, bridge.entries, kotlin, readFileSync(componentIndex, "utf8"), shared)
        : null
      if (!revision) console.warn("[kjs] No reliable component map, using full reload")
      appendFileSync(join(out, p.module + ".mjs"), "\nexport const __kjsRevision = " + JSON.stringify(revision) + ";\n")
    }
    renameSync(gen, join(out, "bindings"))
    if (components.length) renameSync(join(work, "generated"), join(out, "generated"))
    writeFileSync(join(out, "key"), key)
    writeFileSync(join(out,"artifacts.json"),inventory(out,key))
    for (const file of needed) {
      if (!existsSync(join(out,relative(p.output,file)))) throw Error("Missing Kotlin output: "+file)
    }
    if (!intact(out,key)) throw Error("Kotlin output verification failed for "+p.name)
    publish(out, p.output, work)
    return artifacts(p, true, emit)
  } finally {
    rmSync(work, { force: true, recursive: true })
  }
}
