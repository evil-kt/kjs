import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, copyFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { provision, versions, type Toolchain } from "./toolchain.js"

export const kotlinVersion = versions.kotlin

export function compilerFlags(tools: Toolchain) {
  const c = tools.compilerOptions
  const perFile = c.freeCompilerArgs?.includes("-Xir-per-file") ?? false
  const common = ["-target", c.target ?? "es2015", "-module-kind", c.moduleKind ?? "es",
    ...(c.languageVersion ? ["-language-version", c.languageVersion] : []),
    ...(c.apiVersion ? ["-api-version", c.apiVersion] : []),
    ...(c.optIn ?? []).map(v => "-opt-in=" + v), ...(c.freeCompilerArgs ?? []).filter(v=>v!=="-Xir-per-file")]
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

// The patched classes and the plugin must share the compiler's class loader.
// Unrelated compiler plugins continue to use the normal Kotlin class path.
export function compilerClasspath(tools: Toolchain, plugin?: string) {
  const overlay = plugin && join(plugin, "overlay")
  return plugin && overlay && existsSync(overlay) ? [overlay,plugin,...tools.compiler] : tools.compiler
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

  function compile(phase: string, args: string[]) {
    const inputs = phase === "link" && tools.sharedStdlib ? libraries + delimiter + tools.sharedStdlib.layout : libraries
    const env = inference ? { ...process.env, KJS_SOCKET: inference.socket,
      KJS_KLIB_INDEX: phase === "frontend" ? inference.index : undefined } : process.env
    const result = spawnSync(java, [
      "--enable-native-access=ALL-UNNAMED",
      ...(flags.perFile && pluginDir && phase === "frontend" ? ["-Dkjs.fileIndex=" + join(work,"modules.tsv")] : []),
      ...(extra.componentIndex && phase !== "link" ? ["-Dkjs.componentIndex=" + extra.componentIndex,
        ...hmrProperties(extra.tools?.hmr)] : []),
      "-cp", phase === "link" ? tools.compiler.join(delimiter) : classpath, "org.jetbrains.kotlin.cli.js.K2JSCompiler",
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
    // Whole-program Kotlin DCE also rewrites constructor and method names.
    // Separately compiled modules need the unoptimized ABI on both sides.
    const mode = tools.sharedStdlib ? (flags.perFile ? [] : ["-Xir-per-module"]) : ["-Xir-dce"]
    compile("link", ["-Xir-produce-js", ...mode,
      ...flags.link, "-Xinclude=" + klib, "-ir-output-dir", out])
  }
  mkdirSync(out, { recursive: true })
  if (extra.kind && extra.kind !== "check") copyFileSync(klib, join(out, name + ".klib"))
}
