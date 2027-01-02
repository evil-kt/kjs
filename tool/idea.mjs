// Invoked by the IDE only after project trust. The plugin owns stdin for
// this process and never needs a global TS socket or a running Vite server.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join, relative, sep, posix } from "node:path"
import { pathToFileURL } from "node:url"
import { createHash, randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import { once } from "node:events"
import { dependencyAdvice } from "./dependency-advice.mjs"
import { provision } from "../lib/toolchain.js"
import { suspendLambdaExports } from "../lib/kotlin.js"
import { projectApi } from "./api.mjs"
import { importCatalog, npmValues } from "./imports.mjs"
import { bindingLocations } from "./bindings.mjs"
import { prepareInputs, publish, compileEnvironment } from "./compile.mjs"
import { compileWithInference } from "./compiler.mjs"
import { environmentsAt, selectProject, importSources, environmentSettings, isGenerated } from "./project.mjs"
import { globSync } from "tinyglobby"
import { startInference } from "./service.mjs"
import { startNavigation } from "./idea-navigation.mjs"
import { documentAdapters, sourceProvider } from "./idea-references.mjs"
import { referenceChannel } from "./idea-queries.mjs"
import { embeddedChannel } from "./embedded.mjs"
import { editorPlugins, editorChannel } from "./editor-plugins.mjs"
import { packageName } from "../lib/bindings.js"
import { negotiateIdea } from "./idea-compatibility.mjs"

// The installed CLI identifies itself, even when npm hoists it or uses a symlink.
const cliPackage = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const cli = { version: cliPackage.version, protocol: cliPackage.kjsIdea.protocol, node: process.versions.node }
if (process.env.KJS_IDEA_CAPABILITIES) {
  Object.assign(cli,negotiateIdea(cliPackage,JSON.parse(process.env.KJS_IDEA_CAPABILITIES)))
}
// Only the installed host negotiates the JVM language ABI. Check the same
// bytes on both sides to catch npm replacing a package during an import.
if (process.env.KJS_IDEA_LANGUAGE) {
  if (process.env.KJS_IDEA_LANGUAGE !== String(cliPackage.kjsIdea.language))
    throw Error("Incompatible kjs IDEA language ABI")
  cli.language=createHash("sha256").update(readFileSync(new URL("../lib/kjs-language.jar",import.meta.url))).digest("hex")
}

// A file with no exports has no exporter in K2JS's manifest. Give it an
// empty IDE-only module on initial sync so a first unsaved public declaration has
// a stable TS document and both import routes. The CLI and Vite graphs
// never see these placeholders. No draft text is written to these files.
export function liveEntries(root,kotlin,out,entry) {
  const result = JSON.parse(readFileSync(join(out,"kt-modules.json"),"utf8"))
  const additions=[]
  for (const source of kotlin) {
    const file = relative(root,source).split(sep).join("/")
    if (Object.hasOwn(result,file) || !file.endsWith(".kt") || file.includes("\\") ||
        file.split("/").some(part=>!part || part===".." || part===".")) continue
    const base = file.slice(0,-3)
    const mirror = "kt/"+base+".d.kt.ts"
    const module = "live/"+base+".mjs"
    const target = join(out,"live",base+".d.mts")
    const adapter = join(out,mirror)
    mkdirSync(dirname(target),{recursive:true})
    mkdirSync(dirname(adapter),{recursive:true})
    writeFileSync(target,"type Nullable<T> = T | null | undefined\nexport {};\n",{flag:"wx"})
    writeFileSync(adapter,"export * from "+JSON.stringify(posix.relative(posix.dirname(mirror),module))+";\n",{flag:"wx"})
    result[file] = module
    additions.push("export * from "+JSON.stringify("./"+module)+";")
  }
  if (additions.length) writeFileSync(join(out,entry),"\n"+additions.join("\n")+"\n",{flag:"a"})
  return result
}

// Scope the IDE index to real application sources. TS handles its configured
// JS/TS roots. Framework documents need an additional discovery step.
function referenceSources(p, scripts) {
  const patterns = p.roots.flatMap(dir => Object.keys(documentAdapters).map(ext =>
    (relative(p.root,dir) || ".") + "/**/*" + ext))
  const projected = globSync(patterns, {
    cwd:p.root, absolute:true, ignore:p.exclude, followSymbolicLinks:false
  })
  return [...new Set([
    ...scripts.filter(f => /\.[cm]?[jt]sx?$/.test(f) && !/\.d\.[cm]?ts$/.test(f)), ...projected
  ])].filter(file => file.startsWith(p.root+sep) && !relative(p.root,file).split(sep)
    .some(s => [".kjs",".kjs-idea","node_modules","dist"].includes(s)) &&
    existsSync(file) && realpathSync(file)===file)
}

// IDEA owns each source tree once. When environments overlap, make the user's
// selection the owner. The CLI still builds every requested variant.
export async function openIdeaProject(root, send, additions, messages) {
  const graph = environmentsAt(root)
  root = graph[0].root
  const overlaps = (p,q) => p !== q && p.roots.some(a=>q.roots.some(b=>
    a===b || a.startsWith(b+sep) || b.startsWith(a+sep)))
  const variants = graph.filter(p=>graph.some(q=>overlaps(p,q)))
  const choices = variants.length ? variants : graph
  const selected = selectProject(choices, choices.find(p => p.name === process.env.KJS_IDEA_ENV)?.name)
  const active = []
  for (const p of [selected, ...graph.filter(p => p !== selected)]) {
    if (!active.some(other=>overlaps(p,other))) active.push(p)
  }
  // Keep module identities stable when a selection only changes an overlapping variant.
  active.sort((a, b) => graph.indexOf(a) - graph.indexOf(b))
  const preferred = selectProject(graph)
  const primary = active.includes(preferred) ? preferred : active.find(p=>overlaps(p,preferred)) ?? selectProject(active)
  active.unshift(...active.splice(active.indexOf(primary), 1))
  const output = join(root, ".kjs-idea")
  const marker = ".generated-by-kjs"
  const generation = randomUUID()
  const services = [], models = [], declarations = []
  const providers = []
  const embedded = new Map()
  const embeddedKotlin = !!messages && cli.capabilities?.includes("embedded-kotlin")
  if (embeddedKotlin) services.push(embeddedChannel(messages,send,embedded))
  const editors = new Map()
  if (messages) services.push(editorChannel(messages,send,editors))
  const cache = join(root, ".kjs")
  mkdirSync(cache, { recursive: true })
  const work = mkdtempSync(join(cache, "idea-"))
  const close = async () => { await Promise.all(services.map(s => s.close())) }
  try {
    if (existsSync(output) && !existsSync(join(output, marker))) throw new Error("Refusing to replace an unmanaged folder: " + output)
    const next = join(work, "model")
    mkdirSync(next)
    writeFileSync(join(next, marker), generation)
    const required = new Set(active.flatMap(p => p.dependencies))
    for (const dep of graph) if (required.has(dep)) await compileEnvironment({ ...dep, outputDir: undefined })
    for (const p of active) {
      const tools = await provision(p.tools).catch(error=>{error.environment=p.name;throw error})
      const { kotlin, scripts } = importSources(p, { allowEmpty: true, idea:true, additions, embeddedKotlin })
      const candidates = messages ? referenceSources(p,scripts) : []
      const reverse = ["library","application"].includes(p.kind) && p.tools.compilerOptions.generateDts &&
        [...new Set([...scripts,...candidates])].some(f => /virtual:kotlin|\.kt["']/.test(readFileSync(f, "utf8")))
      const bindingInputs=p.imports.entries.filter(e=>e.loader).map(e=>e.source)
      if (additions) p.bindingBuffers=new Map(bindingInputs.filter(f=>additions.has(f) && !p.imports.embedded?.owned.has(f)).map(f=>[f,additions.get(f)]))
      const api = projectApi(p, undefined, {idea:true})
      const scratch = join(work, p.name + "-build")
      mkdirSync(scratch)
      const components = prepareInputs(p, api, tools, scratch, false, kotlin)
      api.context.catalog = importCatalog(p,scripts,api.completions)
      const sub = p.multi ? p.name : ""
      const generated = join(next, sub, "kotlin")
      mkdirSync(generated, { recursive: true })
      cpSync(join(scratch, "bindings"), join(generated, "bindings"), { recursive: true })
      const docs = p.imports.embedded
      if (docs) {
        embedded.set(p.name,docs)
        // Only the module context is persistent. Imports belong to the live
        // fragment so an alias or removal never resolves against stale imports.
        for (const doc of docs.documents) writeFileSync(join(generated,doc.anchor),
          ["package dev.kjs.embedded","private fun context_"+doc.anchor.slice(0,-3)+"() { Unit }",""].join("\n"))
      }
      const typeNames=api.typeNames ?? {}
      for (const [file,text] of api.editorBindings ?? []) writeFileSync(join(generated,"bindings",file),text)
      // A stock K2 session refines return types at calls, but cannot
      // intercept member lookup on a binary-annotated external val. Route
      // only the IDE copy through a private getter. Keep real KSP, IR and
      // reverse declaration inputs untouched in scratch.
      if (api.bindings?.length) {
        for (const route of p.imports.entries) {
          const symbols=api.bindings.filter(s=>s.alias===route.alias)
          if (!symbols.length) continue
          const file="Npm_"+route.alias+".kt"
          const body=api.editorBindings?.get(file) ?? api.npm.get(route.alias)
          // Mixed npm modules also contain ordinary functions and types.
          // Replace just the claimed values, retaining the navigation file.
          const claimed=new Set(symbols.map(s=>"external val "+packageName(s.export)+': @dev.kjs.JsView("'+s.view+'") dev.kjs.jsinfer'))
          const lines=body.split("\n").filter(line=>!line.startsWith("@file:JsModule(") && !claimed.has(line))
          for (const [index,symbol] of symbols.entries()) {
            const ref="__kjsView_"+route.alias+"_"+index
            lines.push('private external fun '+ref+'(): @dev.kjs.JsView("'+symbol.view+'") dev.kjs.jsinfer',
              "val "+packageName(symbol.export)+" get() = "+ref+"()")
          }
          writeFileSync(join(generated,"bindings",file),lines.join("\n")+"\n")
        }
      }
      if (components.length) cpSync(join(scratch, "generated"), join(generated, "components"), { recursive: true })
      const types = join(sub, basename(p.types))
      const routes = new Map(p.imports.entries.map(e=>[e.alias,e]))
      for (const alias of api.navigation?.keys() ?? []) if (!routes.has(alias)) routes.set(alias,{alias})
      const bridges = [...routes.values()].flatMap(e=>{
        const symbols = (api.symbols ?? []).filter(s=>s.alias===e.alias && s.source?.file)
        const targets=api.navigation?.get(e.alias) ?? symbols.map(s=>({name:s.export,...s.source}))
        const file = e.source ?? targets[0]?.file
        if (!file) return []
        const runtime = e.source ? undefined : e.module ?? p.npm[e.alias]?.package
        const members = [...api.memberNavigation?.get(e.alias) ?? [],...symbols.flatMap(bindingLocations)]
        return [{generated:join(output,sub,"kotlin/bindings/Npm_"+e.alias+".kt"),file,targets,runtime,members}]
      })
      if (p.api) bridges.push({generated:join(output,sub,"kotlin/bindings/Local.kt"),file:p.api})
      const consumers = reverse || bridges.length ? candidates : []
      if (existsSync(join(output, types))) cpSync(join(output, types), join(next, types))
      const service = tools.projection && !api.empty ? await startInference(api.header, api.base, api.context) : null
      if (service) services.push(service)
      const modules = p.dependencies.filter(dep => active.includes(dep))
      const included = new Set(kotlin)
      const excluded = [...new Set(p.roots.flatMap(cwd => globSync("**/*.kt", {
        cwd, absolute: true, ignore: ["**/node_modules/**", "**/.kjs/**", "**/.kjs-idea/**", "**/dist/**"],
        followSymbolicLinks: false
      })))].filter(file => !included.has(file) && !active.some(other =>
        other !== p && other.roots.some(source => file.startsWith(source + sep))))
      const editor=messages && editorPlugins(p,tools,process.env.KJS_EDITOR_BRIDGE)
      if (editor) editors.set(p.name,editor)
      models.push({ typeNames, embedded:docs && {documents:docs.documents,extensions:docs.extensions}, editor:editor?.config, advice:p.imports.advice, callHints:api.hints, npmValues: tools.projection ? npmValues(api.context) : [], environment:environmentSettings(p), module: p.name, socket: service?.endpoint, source: p.src, roots: p.roots, files: kotlin, scripts,
        excluded, consumers, bridges, reverse, bindingInputs,
        generated: join(output, sub, "kotlin"), libraries: tools.classpath.filter(lib => !modules.some(dep => dep.klib === lib)),
        options: {...tools.compilerOptions,suspendLambdas:suspendLambdaExports(tools)},
        typescript: { fallback: p.fallback }, modules: modules.map(dep => dep.name),
        packages: p.tools.packages.map(pkg => pkg.manifest), hmr: tools.hmr,
        outputDir:p.outputDir,
        watch: [...new Set([...p.watches,...api.inputs,...(api.navigationInputs ?? []),...(api.context.snapshotInputs ?? []),...p.imports.resources])].filter(f=>!isGenerated(p,f)),
        dependsOn: p.dependsOn, friends: p.friends,
        processors: tools.processors, compilerPlugins: tools.plugins,
        bindings: api.files.map(f => basename(f)), components: components.length })
      let available = false
      if (reverse) {
        declarations.push(async () => {
          const out = join(scratch, "types")
          const kmrOutput = messages ? join(scratch,"kmr-origins.json") : undefined
          await compileWithInference(api, [...kotlin, ...components], p.module, scratch, out, { ...tools, tools, kind: p.kind, kmrOutput })
          const path = join(output, types)
          if (readFileSync(join(output, marker), "utf8") === generation) {
            const entries = p.perFile && messages ? liveEntries(p.root,kotlin,out,basename(p.types)) : {}
            if (p.perFile) {
              for (const child of globSync(["**/*.d.mts","kt/**/*.d.kt.ts"],{cwd:out})) {
                if (child !== basename(p.types)) cpSync(join(out,child),join(output,sub,child))
              }
            }
            renameSync(join(out, basename(p.types)), path)
            let layout
            if (messages) {
              const origins = existsSync(kmrOutput) ? JSON.parse(readFileSync(kmrOutput,"utf8")) : []
              const provider = sourceProvider(p,consumers,path,entries,{origins})
              providers.push(provider)
              layout = provider.layout
              available = true
            }
            send({ event: "types", module: p.name, path, layout, projectionAnnotations:editor?.config.projectionAnnotations })
          }
        })
      }
      if (messages && (reverse || consumers.length)) declarations.push(async () => {
        if (!available) providers.push(sourceProvider(p,consumers,null,{}, {missing:reverse}))
      })
    }
    if (process.env.KJS_IDEA_NAVIGATION === "1") {
      services.push(await startNavigation(next,new Set(models.flatMap(m=>m.files)),send))
    }
    publish(next, output, work)
    send({ event: "model", cli, projection: "ts-view-2", ...models[0], models, selected: selected.name,
      variants: variants.map(p=>p.name), environments: graph.map(p => p.name) })
    for (const emit of declarations) {
      try { await emit() } catch (error) { send({ event: "diagnostic", message: error.message }) }
    }
    if (messages) {
      services.push(referenceChannel(messages,send,providers))
      send({event:"referencesReady"})
    }
    return { close }
  } catch (error) {
    await close()
    throw error
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const send = data => console.log("KJS_IDEA " + JSON.stringify(data))
  const lines = createInterface({input:process.stdin})
  const closed = new Promise(resolve => {
    process.stdin.once("end", resolve)
    process.stdin.once("error", resolve)
    process.once("SIGTERM", resolve)
    process.once("SIGINT", resolve)
    process.stdin.resume()
  })
  try {
    const additions = process.env.KJS_IDEA_IMPORTS==="1" ?
      new Map(Object.entries(JSON.parse((await once(lines,"line"))[0]))) : undefined
    const service = await openIdeaProject(process.cwd(), send, additions,process.env.KJS_IDEA_REFERENCES==="1"?lines:undefined)
    await closed
    await service.close()
  } catch (e) {
    const advice=dependencyAdvice(process.cwd(),e)
    send({ event: "error", message: advice?.message ?? e.message, advice })
    process.exitCode = 1
  } finally {
    process.stdin.pause()
  }
}
