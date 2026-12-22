import { createHash } from "node:crypto"
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, join, relative } from "node:path"
import ts from "typescript"
import { checkDiagnostics } from "../lib/bindings.js"
import { provision } from "../lib/toolchain.js"
import { projectApi } from "./api.mjs"
import { typeContext } from "./typescript.mjs"
import { compileWithInference } from "./compiler.mjs"
import { projectionLibraries } from "./klib.mjs"
import { processKotlin } from "./ksp.mjs"
import { componentBridge, componentRevision } from "./hmr.mjs"
import { environmentsAt, selectProject, sources } from "./project.mjs"

export function checkTS(project, scripts, types, api) {
  if (!scripts.length) return
  const { options: opts, roots } = typeContext(project)
  const paths = Object.fromEntries(Object.entries(project.tsModules).map(([k, v]) => [k, [v]]))
  const program = ts.createProgram([...new Set([...scripts, ...roots])], { ...opts, rootDir: project.root, noEmit: false, declaration: true,
    emitDeclarationOnly: true, noEmitOnError: true, outDir: join(project.cache, "types"),
    paths: { ...opts.paths, ...paths, "virtual:kotlin": [types], ["virtual:kotlin/" + project.name]: [types] } })
  checkDiagnostics("TypeScript check failed", ts.getPreEmitDiagnostics(program))
  if (api.cycle) {
    let final
    const result = program.emit(program.getSourceFile(project.api), (path, data) => {
      if (/\.d\.m?ts$/.test(path)) final = data
    }, undefined, true)
    checkDiagnostics("TS declaration check failed", result.diagnostics)
    if (!final || final.trim() !== api.declaration.trim()) throw new Error("TS API changed after resolving Kotlin")
  }
}

export function fingerprint(project, kotlin, api) {
  const hash = createHash("sha256")
  const add = data => hash.update(data).update("\0")
  add(api.header)
  add(api.kotlin)
  add(api.ambient ?? "")
  add(JSON.stringify([...api.npm]))
  add(JSON.stringify([project.name, project.config, project.platform, project.kind, project.ts?.options]))
  add(JSON.stringify(project.tools))
  if (project.sidecar) add(readFileSync(project.api))
  for (const file of [project.manifest, ...api.inputs, ...project.platform.sources, ...project.tools.moduleLibraries,
    join(project.root, "package-lock.json"), join(project.root, "node_modules/.package-lock.json")]) {
    if (existsSync(file)) add(readFileSync(file))
  }
  for (const file of ["toolchain.lock.json", "package.json", "lib/kotlin.js", "lib/toolchain.js", "lib/packages.js", "tool/compiler.mjs",
    "tool/infer.mjs", "tool/service.mjs", "tool/type-ir.mjs", "tool/declaration-facts.mjs", "tool/type-wire.mjs", "tool/ksp.mjs", "tool/api.mjs", "tool/compile.mjs",
    "tool/config.mjs", "tool/project.mjs", "tool/typescript.mjs", "tool/JsSignature.kt", "compiler/overlay/Overlay.kt", "tool/klib.mjs", "tool/declarations.mjs",
    ...readdirSync(new URL("../compiler/fir/", import.meta.url)).filter(f => f.endsWith(".kt")).sort().map(f => "compiler/fir/" + f),
    "tool/hmr.mjs", ...(project.hmr ?
      ["compiler/dev/Incremental.kt", "compiler/dev/Resident.kt", "compiler/dev/FirWorkspace.kt", "compiler/dev/Contract.kt",
        "tool/incremental.mjs", "tool/literals.mjs"] : [])]) {
    add(readFileSync(new URL("../" + file, import.meta.url)))
  }
  const shared = hash.copy().digest("hex")
  for (const file of kotlin) {
    add(relative(project.root, file))
    add(readFileSync(file))
  }
  return { key: hash.digest("hex"), shared }
}

export function publish(next, dest, work) {
  const previous = join(work, "previous")
  if (existsSync(dest)) renameSync(dest, previous)
  try { renameSync(next, dest) }
  catch (error) {
    if (existsSync(previous)) renameSync(previous, dest)
    throw error
  }
}

export function prepareInputs(p, api, tools, work, reuse = false, kotlin = sources(p).kotlin) {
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
    // Optional warm-up hints only. The FIR symbol and its exact constant are
    // authoritative, including aliased annotations and unsaved editor text.
    const hints = new Set()
    for (const f of kotlin) {
      const source = readFileSync(f, "utf8")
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
  for (const [alias, body] of api.npm) binding("Npm_" + alias, body)
  if (!tools.processors.length) return []
  if (!reuse) return processKotlin(p.root, [...kotlin, gen], p.module, work, tools)
  const generated = join(work, "generated")
  cpSync(join(p.output, "generated"), generated, { recursive: true })
  return readdirSync(generated, { recursive: true }).filter(f => f.endsWith(".kt")).map(f => join(generated, f))
}

async function emitLocalApi(p, out) {
  const { rolldown } = await import("rolldown")
  const bundle = await rolldown({
    cwd: p.root, input: p.api,
    platform: p.platform.names.some(n => n === "node" || n === "bun") ? "node" : "browser",
    external: id => !id.startsWith(".") && !id.startsWith("/") && !id.startsWith("\0")
  })
  try {
    await bundle.write({ file: join(out, p.sidecar), format: p.sidecar.endsWith(".mjs") ? "es" : "cjs",
      codeSplitting: false, sourcemap: p.tools.compilerOptions.sourceMap,
      paths: { "virtual:kotlin": "./" + basename(p.js), ["virtual:kotlin/" + p.name]: "./" + basename(p.js) } })
  } finally { await bundle.close() }
}

function artifacts(p, changed) {
  const linked = p.kind === "application" || p.kind === "library"
  const result = { name: p.name, changed, kind: p.kind, ...(p.kind === "check" ? {} : { klib: join(p.output, basename(p.klib)) }),
    ...(linked ? { js: p.js, ...(p.tools.compilerOptions.generateDts ? { types: p.types } : {}) } : {}) }
  if (p.outputDir && p.kind !== "check") {
    mkdirSync(p.outputDir, { recursive: true })
    const sidecar = p.sidecar && join(p.output, p.sidecar)
    for (const path of linked ? [result.js, result.types, result.js + ".map", sidecar, sidecar && sidecar + ".map",
      p.config.output?.includeKlib && result.klib] : [p.klib]) {
      if (path && existsSync(path)) cpSync(path, join(p.outputDir, basename(path)))
    }
  }
  return result
}

export async function compileProject(root, { force = false, dev = false, env, all = false } = {}) {
  const graph = environmentsAt(root, { dev })
  const p = selectProject(graph, env)
  const results = []
  for (const target of all && !env ? graph : [...p.dependencies, p]) {
    if (graph.length > 1) console.log("[kjs] Compiling " + target.name)
    results.push(await compileEnvironment(target === p ? target : dependencyProject(target), force))
  }
  return { ...results.find(r => r.name === p.name), results }
}

// A dependent module always consumes a normal KLIB without any dev-only HMR bridge.
export function dependencyProject(p) {
  if (!p.hmr) return p
  const output = join(p.cache, "current")
  return { ...p, hmr: false, output, js: join(output, basename(p.js)), types: join(output, basename(p.types)) }
}

export async function compileEnvironment(p, force = false) {
  const { kotlin, scripts } = sources(p)
  mkdirSync(p.cache, { recursive: true })
  const api = projectApi(p)
  const { key, shared } = fingerprint(p, kotlin, api)
  const stamp = join(p.output, "key")
  const linked = ["application", "library"].includes(p.kind)
  const needed = [stamp, ...(p.kind === "check" ? [] : [join(p.output, basename(p.klib))]),
    ...(linked ? [p.js, ...(p.sidecar ? [join(p.output, p.sidecar)] : []), ...(p.tools.compilerOptions.generateDts ? [p.types] : [])] : [])]
  if (!force && needed.every(file => existsSync(file)) && readFileSync(stamp, "utf8") === key) {
    checkTS(p, scripts, p.types, api)
    console.log("[kjs] Kotlin cache hit, TS checked")
    return artifacts(p, false)
  }
  const tools = await provision(p.tools)
  const work = mkdtempSync(join(p.cache, "stage-"))
  const out = join(work, "output")
  try {
    const gen = join(work, "bindings")
    const components = prepareInputs(p, api, tools, work, false, kotlin)
    console.log(`[kjs] ${kotlin.length} Kotlin, ${components.length} KSP, ${api.files.length} JS bindings`)
    const bridge = p.hmr ? componentBridge(components, work, tools.hmr) : null
    const componentIndex = bridge?.source ? join(work, "components.tsv") : undefined
    const inputs = [...kotlin, ...components]
    if (bridge?.source) inputs.push(bridge.source)
    await compileWithInference(api, inputs, p.module, work, out, { ...tools, tools, componentIndex, kind: p.kind })
    const types = join(out, basename(p.types))
    if (linked && !existsSync(join(out, basename(p.js)))) throw new Error("Missing JS output for " + p.name)
    if (linked && tools.compilerOptions.generateDts && !existsSync(types)) writeFileSync(types, "export {}\n")
    // Keep the private bridge out of completions and the public TS contract.
    if (bridge?.source) {
      const declarations = readFileSync(types, "utf8")
      writeFileSync(types, declarations.replace(/^export declare function __kjsComponents\(\): .*\n?/m, ""))
    }
    checkTS(p, scripts, types, api)
    if (linked && p.sidecar) await emitLocalApi(p, out)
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
    publish(out, p.output, work)
  return artifacts(p, true)
  } finally {
    rmSync(work, { force: true, recursive: true })
  }
}
