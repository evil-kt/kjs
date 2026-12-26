import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { cacheRoot, provision, versions, type Toolchain } from "./toolchain.js"
import { inspectLibrary, requireRuntime } from "./packages.js"

export const kotlinVersion = versions.kotlin

export function suspendLambdaExports(tools: Toolchain) {
  const c=tools.compilerOptions
  const flag=c.freeCompilerArgs?.find(v=>v.split("=")[0]==="-Xsuspend-lambda-exporting")
  return flag ? flag!=="-Xsuspend-lambda-exporting=false" : !c.languageVersion || Number(c.languageVersion)>=2.4
}

export function compilerFlags(tools: Toolchain) {
  const c = tools.compilerOptions
  const perFile = tools.perFile ?? c.freeCompilerArgs?.includes("-Xir-per-file") ?? false
  const suspendLambdas = suspendLambdaExports(tools) &&
    !c.freeCompilerArgs?.some(v=>v.split("=")[0]==="-Xsuspend-lambda-exporting")
  const common = ["-target", c.target ?? "es2015", "-module-kind", c.moduleKind ?? "es",
    ...(c.languageVersion ? ["-language-version", c.languageVersion] : []),
    ...(c.apiVersion ? ["-api-version", c.apiVersion] : []),
    ...(suspendLambdas ? ["-Xsuspend-lambda-exporting"] : []),
    ...(c.optIn ?? []).map(v => "-opt-in=" + v), ...(c.freeCompilerArgs ?? []).filter(v=>v!=="-Xir-per-file" && v!=="-Xir-per-module")]
  const frontend = tools.friends.length ? ["-Xfriend-modules=" + tools.friends.join(delimiter)] : []
  for (const [id, map] of Object.entries(tools.compilerPluginOptions)) {
    for (const [k, v] of Object.entries(map)) frontend.push("-P", `plugin:${id}:${k}=${v}`)
  }
  const link = [...(perFile ? ["-Xir-per-file"] : []), ...(c.sourceMap ? ["-source-map", "-source-map-embed-sources", "always"] : []),
    ...(c.generateDts !== false ? ["-Xgenerate-dts"] : []), "-main", c.main ?? "noCall"]
  return { common, frontend, link, perFile }
}

export function hmrProperties(hmr?: Toolchain["hmr"]) {
  if (!hmr) return []
  return ["-Dkjs.componentAnnotation=" + hmr.annotation, "-Dkjs.literalPackage=" + hmr.literalPackage,
    "-Dkjs.bodyProperty=" + hmr.bodyProperty, "-Dkjs.bodyFactory=" + hmr.bodyFactory]
}

// Older shared packages still work for ordinary Kotlin code. The linker
// diagnoses only an actual JS entry that needs direct Unit completion.
export function jsBackendProperties(tools: Toolchain) {
  return tools.sharedStdlib && !tools.sharedStdlib.unitCompletion ? ["-Dkjs.legacySharedPromises=true"] : []
}

export async function compilePlugin(source: string | string[], dest: string, tools?: Toolchain) {
  const { java, compiler } = tools ?? await provision()
  const cp = compiler.join(delimiter)
  const result = spawnSync(java, [
    "--enable-native-access=ALL-UNNAMED", "-cp", cp, "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
    "-no-stdlib", "-no-reflect", "-classpath", cp, "-jvm-target", "17", "-d", dest,
    ...(typeof source === "string" ? [source] : source),
  ], { encoding: "utf8" })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error("FIR plugin compilation failed\n" + result.stdout + result.stderr)
}

// Opt in for an entire build. Never retry a failed stock compilation with
// compiler overrides, or share its plugin cache with the compatibility path.
export const stockCompiler = process.env.KJS_STOCK_COMPILER === "1"

export function compilerClasspath(tools: Toolchain, plugin?: string) {
  if (stockCompiler) return plugin ? [...tools.compiler,plugin] : tools.compiler
  const overlay = plugin && join(plugin,"overlay")
  return plugin && overlay && existsSync(overlay) ? [overlay,plugin,...tools.compiler] : tools.compiler
}

// The JS backend is independent of the optional FIR plugin. Cache it by
// compiler version and source, and publish only a complete class directory.
export async function jsBackend(tools: Toolchain) {
  if (stockCompiler && tools.kotlinVersion!=="2.5.0")
    throw Error("The stock JS backend requires Kotlin 2.5.0, found "+tools.kotlinVersion)
  const files = ["backend/JsPipeline.kt","backend/JsEntry.kt","backend/CoroutineInterop.kt","backend/RuntimeCalls.kt",
    ...(tools.kotlinVersion==="2.4.21" ? ["backend/JsDriver24.kt"] : ["backend/Backend.kt","backend/JsDriver.kt"]),
    ...(stockCompiler ? [] : ["overlay/CoroutineBoundary.kt"])]
  const sources = files.map(file =>
    fileURLToPath(new URL("../compiler/" + file,import.meta.url)))
  const hash = createHash("sha256").update(tools.kotlinVersion)
  for (const source of sources) hash.update(readFileSync(source))
  const cache = join(cacheRoot,"plugins")
  const dest = join(cache,(stockCompiler ? "js-driver-" : "js-backend-")+hash.digest("hex").slice(0,20))
  if (existsSync(dest)) return dest
  mkdirSync(cache,{recursive:true})
  const work = mkdtempSync(join(cache,"backend-stage-"))
  try {
    await compilePlugin(sources,work,tools)
    if (tools.kotlinVersion!=="2.4.21") {
      mkdirSync(join(work,"META-INF/services"),{recursive:true})
      writeFileSync(join(work,"META-INF/services/dev.kjs.backend.Backend"),"dev.kjs.backend.JsDriver\n")
    }
    if (!stockCompiler) {
      execFileSync(tools.java,["-cp",[work,...tools.compiler].join(delimiter),
        "dev.kjs.backend.CoroutineBoundaryKt",work])
    }
    try { renameSync(work,dest) }
    catch (error) { if (!existsSync(dest)) throw error }
    return dest
  } finally {
    rmSync(work,{recursive:true,force:true})
  }
}

export async function compileKotlin(files: string[], name: string, work: string, out: string, pluginDir?: string,
                                    inference?: { socket: string, index?: string },
                                    extra: { libraries?: string[], plugins?: string[], tools?: Toolchain, componentIndex?: string,
                                      discoverOnly?: boolean, kind?: string } = {}) {
  const tools = extra.tools ?? await provision()
  const { java, stdlib } = tools
  const flags = compilerFlags(tools)
  const classpath = compilerClasspath(tools, pluginDir).join(delimiter)
  const libraries = [...(tools.includeStdlib ? [stdlib] : []), ...(extra.libraries ?? tools.libraries)].join(delimiter)

  function compile(phase: string, args: string[], cp = classpath) {
    const inputs = phase === "link" && tools.sharedStdlib ? libraries + delimiter + tools.sharedStdlib.layout : libraries
    const env = inference ? { ...process.env, KJS_SOCKET: inference.socket, KJS_FIR_BINDINGS:stockCompiler ? join(work,"fir-bindings") : undefined,
      KJS_EXPORT_SOURCES: phase === "frontend" ? join(work,"export-sources") : undefined,
      KJS_KLIB_INDEX: phase === "frontend" ? inference.index : undefined } : process.env
    const result = spawnSync(java, [
      "--enable-native-access=ALL-UNNAMED",
      ...(phase === "link" ? ["-Dkjs.linkModule="+name,...jsBackendProperties(tools)] : []),
      ...(flags.perFile && pluginDir && phase === "frontend" ? ["-Dkjs.fileIndex=" + join(work,"modules.tsv")] : []),
      ...(extra.componentIndex && phase !== "link" ? ["-Dkjs.componentIndex=" + extra.componentIndex,
        ...hmrProperties(extra.tools?.hmr)] : []),
      "-cp", cp, phase==="link" ? "dev.kjs.backend.JsEntryKt" :
        stockCompiler && phase==="frontend" && pluginDir ? "dev.kjs.query.StandaloneKt" : "org.jetbrains.kotlin.cli.js.K2JSCompiler",
      ...(inputs ? ["-libraries", inputs] : []), ...flags.common,
      "-ir-output-name", name, ...args,
    ], { env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 })
    if (result.error) throw new Error(`Cannot start Java (JDK 17+): ${result.error.message}`)
    const output = (result.stdout + result.stderr).trim()
    if (result.status !== 0) throw new Error(`Kotlin/JS ${phase} failed\n${output}`)
    if (output) console.log(output)
  }

  // Local bindings share the Kotlin module, so they can reference real Kotlin types.
  const klibs = join(work, "klib")
  const frontendFlags = [...flags.frontend, ...[pluginDir, ...(extra.plugins ?? [])].filter(Boolean).map(path => "-Xplugin=" + path)]
  compile("frontend", [...frontendFlags, "-ir-output-dir", klibs, ...files])
  if (extra.discoverOnly) return
  const klib = join(klibs, name + ".klib")
  if (extra.kind !== "klib" && extra.kind !== "check") {
    // The final JS bundler owns reachability, including non-Kotlin callers.
    const mode = tools.sharedStdlib && !flags.perFile ? ["-Xir-per-module"] : []
    const backend = await jsBackend(tools)
    const linkClasspath = stockCompiler ? [...tools.compiler,backend] : [backend,...tools.compiler]
    compile("link", ["-Xir-produce-js", ...mode,
      ...flags.link, "-Xinclude=" + klib, "-ir-output-dir", out], linkClasspath.join(delimiter))
  }
  mkdirSync(out, { recursive: true })
  if (extra.kind && extra.kind !== "check") {
    const dest = join(out,name + ".klib")
    copyFileSync(klib, dest)
    if (tools.includeStdlib) requireRuntime(dest,tools.stdlibAbi,
      (extra.libraries ?? tools.libraries).some(path=>inspectLibrary(path).module==="dev.kjs.runtime"))
  }
}
