import { execFile, execFileSync, spawnSync } from "node:child_process"
import { promisify } from "node:util"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { delimiter, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { cacheRoot, provision, versions, type Toolchain } from "./toolchain.js"
import { inspectLibrary, requireRuntime } from "./packages.js"

export const kotlinVersion = versions.kotlin
const execute = promisify(execFile)

// Windows 上共享源码路径可能同时出现在源文件列表与 -Xcommon-sources 中。
// 使用 JDK 参数文件传递完整参数，保持编译器自身的参数与校验不变。
export function javaArgs(work: string, args: string[], java = "java"): string[] {
  if (process.platform !== "win32" || args.reduce((sum,arg)=>sum+arg.length+3,0)<28000) return args
  return ["@"+writeJavaArgFile(work,args,java)]
}

export function writeJavaArgFile(work: string, args: string[], java: string): string {
  const file=join(work,"java.args")
  if (args.some(arg=>arg.includes("\0"))) throw Error("Java arguments cannot contain NUL")
  if (args.some(arg=>/[^\x00-\x7f]/.test(arg))) {
    // Node 写入 UTF-8 前会替换孤立的代理项，不能等到 JVM 端才检查。
    if (args.some(arg=>/[\uD800-\uDFFF]/u.test(arg))) throw Error("Invalid Unicode in Java argument")
    const encoder=fileURLToPath(new URL("../compiler/cli/ArgEncoding.java",import.meta.url))
    // 通过 UTF-8 标准输入传递绝对路径，避开启动器的本机编码和 JVM 的 user.dir。
    const dir=mkdtempSync(join(work,"arg-"))
    try {
      const output=resolve(dir,"encoded.bin")
      // 保留调用方工作目录，确保 JDK_JAVA_OPTIONS 中的相对路径仍指向同一文件。
      execFileSync(java,[encoder],{
        input:output+"\0"+args.join("\0"),stdio:["pipe","ignore","pipe"],windowsHide:true
      })
      // 启动器按字节解析转义，双字节字符中的 0x5c 也要转义。
      args=readFileSync(output,"latin1").split("\0")
    } finally { rmSync(dir,{recursive:true,force:true,maxRetries:3}) }
  }
  const escaped=args.map(arg=>'"'+arg.replaceAll("\\","\\\\").replaceAll('"','\\"')
    .replaceAll("\r","\\r").replaceAll("\n","\\n").replaceAll("\t","\\t")+'"')
  writeFileSync(file,escaped.join("\n")+"\n","latin1")
  return file
}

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

// Put Kotlin's own JARs first. kjs contributes only its driver and plugin.
export function compilerClasspath(tools: Toolchain, plugin?: string) {
  return plugin ? [...tools.compiler,plugin] : tools.compiler
}

// The JS backend is independent of the optional FIR plugin. Cache it by
// compiler version and source, and publish only a complete class directory.
export async function jsBackend(tools: Toolchain) {
  const files = ["backend/JsPipeline.kt","backend/InlineValues.kt","backend/JsEntry.kt","backend/CoroutineInterop.kt","backend/RuntimeCalls.kt",
    ...(tools.kotlinVersion==="2.4.21" ? ["backend/JsDriver24.kt"] : ["backend/Backend.kt","backend/JsDriver.kt"])]
  const sources = files.map(file =>
    fileURLToPath(new URL("../compiler/" + file,import.meta.url)))
  const hash = createHash("sha256").update(tools.kotlinVersion)
  for (const source of sources) hash.update(readFileSync(source))
  const cache = join(cacheRoot,"plugins")
  const dest = join(cache,"js-driver-"+hash.digest("hex").slice(0,20))
  if (existsSync(dest)) return dest
  mkdirSync(cache,{recursive:true})
  const work = mkdtempSync(join(cache,"backend-stage-"))
  try {
    await compilePlugin(sources,work,tools)
    if (tools.kotlinVersion!=="2.4.21") {
      mkdirSync(join(work,"META-INF/services"),{recursive:true})
      writeFileSync(join(work,"META-INF/services/dev.kjs.backend.Backend"),"dev.kjs.backend.JsDriver\n")
    }
    try { renameSync(work,dest) }
    catch (error) { if (!existsSync(dest)) throw error }
    return dest
  } finally {
    rmSync(work,{recursive:true,force:true})
  }
}

export async function compileKotlin(files: string[], name: string, work: string, out: string, pluginDir?: string,
                                    inference?: { socket: string, index?: string, kmrOutput?: string },
                                    extra: { libraries?: string[], plugins?: string[], tools?: Toolchain, componentIndex?: string,
                                      discoverOnly?: boolean, kind?: string } = {}) {
  const tools = extra.tools ?? await provision()
  const { java, stdlib } = tools
  const flags = compilerFlags(tools)
  const classpath = compilerClasspath(tools, pluginDir).join(delimiter)
  const libraries = [...(tools.includeStdlib ? [stdlib] : []), ...(extra.libraries ?? tools.libraries)].join(delimiter)

  async function compile(phase: string, args: string[], cp = classpath) {
    const inputs = phase === "link" && tools.sharedStdlib ? libraries + delimiter + tools.sharedStdlib.layout : libraries
    const env = inference ? { ...process.env, KJS_SOCKET: inference.socket, KJS_FIR_BINDINGS:join(work,"fir-bindings"),
      KJS_EXPORT_SOURCES: phase === "frontend" ? join(work,"export-sources") : undefined,
      KJS_KLIB_INDEX: phase === "frontend" ? inference.index : undefined } : process.env
    // A snapshot-only session can activate its checker on the first JVM
    // request. Keep the parent event loop available to serve that request.
    const result = await execute(java, javaArgs(work, [
      "--enable-native-access=ALL-UNNAMED",
      ...(phase==="frontend" && inference?.kmrOutput ? ["-Dkjs.kmrOutput="+inference.kmrOutput] : []),
      ...(phase === "link" ? ["-Dkjs.linkModule="+name,...jsBackendProperties(tools)] : []),
      ...(flags.perFile && pluginDir && phase === "frontend" ? ["-Dkjs.fileIndex=" + join(work,"modules.tsv")] : []),
      ...(extra.componentIndex && phase !== "link" ? ["-Dkjs.componentIndex=" + extra.componentIndex,
        ...hmrProperties(extra.tools?.hmr)] : []),
      "-cp", cp, phase==="link" ? "dev.kjs.backend.JsEntryKt" :
        phase==="frontend" && inference && pluginDir ? "dev.kjs.query.StandaloneKt" : "org.jetbrains.kotlin.cli.js.K2JSCompiler",
      ...(inputs ? ["-libraries", inputs] : []), ...flags.common,
      "-ir-output-name", name, ...args,
    ],java), { env, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).catch(error => {
      if (typeof error.code === "string" && !error.stdout && !error.stderr)
        throw new Error(`Cannot start Java (Java ${versions.runtime}+): ${error.code}`)
      const details = ((error.stdout ?? "") + (error.stderr ?? "")).trim()
      throw new Error(`Kotlin/JS ${phase} failed\n${details || error.signal || error.code}`)
    })
    const output = (result.stdout + result.stderr).trim()
    if (output) console.log(output)
  }

  // Local bindings share the Kotlin module, so they can reference real Kotlin types.
  const klibs = join(work, "klib")
  const frontendFlags = [...flags.frontend, ...[pluginDir, ...(extra.plugins ?? [])].filter(Boolean).map(path => "-Xplugin=" + path)]
  await compile("frontend", [...frontendFlags, "-ir-output-dir", klibs, ...files])
  if (extra.discoverOnly) return
  const klib = join(klibs, name + ".klib")
  if (extra.kind !== "klib" && extra.kind !== "check") {
    // The final JS bundler owns reachability, including non-Kotlin callers.
    const mode = tools.sharedStdlib && !flags.perFile ? ["-Xir-per-module"] : []
    const backend = await jsBackend(tools)
    const linkClasspath = [...tools.compiler,backend]
    await compile("link", ["-Xir-produce-js", ...mode,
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
