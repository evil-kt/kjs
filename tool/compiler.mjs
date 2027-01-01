import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { compileKotlin, compilePlugin, kotlinVersion } from "../lib/kotlin.js"
import { cacheRoot, provision } from "../lib/toolchain.js"
import { withInference } from "./service.mjs"
import { embedProjections } from "./klib.mjs"
import { publicValues, linkValues, applyValues } from "./export-values.mjs"
import { publicModule } from "./declarations.mjs"
import { linkSharedStdlib } from "./stdlib.mjs"
import { emitFiles, indexSources } from "./file-modules.mjs"
import { kmrJar, kmrFiles } from "./kmr.mjs"

// Run before the application's own TS check and before committing the output
// directory. An invalid public contract must not replace a working module.
export function emitPublicModule(out, name, index, libraries, generateDts = true, moduleKind="es", values=[]) {
  if (!index && !libraries?.length && !values.length) return
  if (values.length && moduleKind!=="es") throw Error("Plugin values require ES modules")
  const jsFile = join(out, name + (moduleKind==="es" ? ".mjs" : ".js"))
  const dtsFile = join(out, name + (moduleKind==="es" ? ".d.mts" : ".d.ts"))
  const js = readFileSync(jsFile, "utf8")
  const types = generateDts && existsSync(dtsFile) ? readFileSync(dtsFile, "utf8") : undefined
  const result = publicModule(js, types, index, libraries, undefined, moduleKind)
  if (values.length) applyValues(result,linkValues(values,new Map([[jsFile,result.js]])).get(jsFile))
  if (js !== result.js) writeFileSync(jsFile, result.js)
  if (types !== result.types) writeFileSync(dtsFile, result.types)
}

const service = "META-INF/services/org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar"

export async function pluginDir(tools, runner = false, observe = false) {
  tools ??= await provision()
  const sources = runner ? ["Incremental.kt", "Resident.kt", "FileEmitter.kt", "FirWorkspace.kt", "Contract.kt", "SourceAbi.kt", "MemberHmr.kt"].map(file => join(import.meta.dirname, "../compiler/dev", file)) :
    readdirSync(join(import.meta.dirname, "../compiler/fir")).filter(f => f.endsWith(".kt")).sort().map(file =>
      join(import.meta.dirname, "../compiler/fir", file))
  const lightTree=(tools?.kotlinVersion ?? kotlinVersion)==="2.4.21" ? "LightTree24.kt" : "LightTree25.kt"
  if (runner) sources.push(join(import.meta.dirname,"../compiler/backend/Backend.kt"))
  sources.push(join(import.meta.dirname,"../compiler/cli/Frontend.kt"))
  if (!runner) for (const file of ["Standalone.kt","ImportPhase.kt","CompilerMessages.kt",lightTree]) sources.push(join(import.meta.dirname,"../compiler/cli",file))
  const hash = createHash("sha256").update(tools?.kotlinVersion ?? kotlinVersion)
  const bridge = join(import.meta.dirname,"..",kmrJar)
  const model = readFileSync(bridge)
  hash.update("kmr-host-v1").update(model)
  if (observe) sources.push(join(import.meta.dirname,"../compiler/cli/KmrCapture.kt"))
  for (const file of sources) hash.update(readFileSync(file))
  const cache = join(cacheRoot, "plugins")
  mkdirSync(cache, { recursive: true })
  const dest = join(cache, (runner ? "runner-" : "plugin-") + hash.digest("hex").slice(0, 20))
  const marker = join(dest, runner ? "dev/kjs/dev/IncrementalKt.class" : service)
  if (existsSync(marker)) return dest
  const temp = mkdtempSync(join(cache, "plugin-stage-"))
  try {
    await compilePlugin(sources, temp, {...tools,compiler:[...tools.compiler,bridge]})
    // A resident process already loads the plugin. Keep one copy of the
    // shared model and only install the ABI-specific K2 reader on demand.
    if (!runner) {
      for (const [file,bytes] of Object.entries(kmrFiles(model))) {
        if (!file.startsWith("dev/evilkt/kmr/") || file.startsWith("dev/evilkt/kmr/ide/")) continue
        if (!observe && file.startsWith("dev/evilkt/kmr/k2/")) continue
        const target=join(temp,file)
        mkdirSync(dirname(target),{recursive:true})
        writeFileSync(target,bytes,{flag:"wx"})
      }
      mkdirSync(join(temp,"META-INF/services"),{recursive:true})
      if (observe) writeFileSync(join(temp,"META-INF/services/dev.kjs.query.FirObserver"),"dev.kjs.query.KmrCapture\n")
      writeFileSync(join(temp,"META-INF/services/dev.kjs.cli.Frontend"),"dev.kjs.query.StandaloneFrontend\n")
      writeFileSync(join(temp, service), "dev.kjs.query.QueryCliRegistrar\ndev.kjs.query.JsFileRegistrar\n")
    }
    // Windows 扫描新编译的 class 时可能暂时占用目录。只重试发布动作，仍须验证完整标记。
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(temp, dest)
        break
      } catch (error) {
        if (existsSync(marker)) break
        if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt >= 8) throw error
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)))
      }
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return dest
}

export async function compileWithInference(api, sources, name, work, out, extra) {
  const runtime = extra?.tools?.sharedStdlib
  if (extra?.tools?.perFile &&
      !extra.discoverOnly && ["application","library"].includes(extra.kind)) {
    const split = join(work,"files")
    const index = await compileModule(api,sources,name,work,split,{...extra,perFile:true})
    emitFiles({split,out,name,runtime,index,values:publicValues(api,sources),libraries:api.context?.libraries,types:extra.tools.compilerOptions.generateDts,
      api:extra.sidecars?.length ? new Set(extra.sidecars) : undefined})
    indexSources(work,out,api.context.root,sources)
    return
  }
  if (runtime && !extra.discoverOnly && ["application","library"].includes(extra.kind)) {
    const split = join(work,"split")
    await compileModule(api,sources,name,work,split,extra)
    await linkSharedStdlib(runtime,split,out,name,extra.sidecars)
    return
  }
  return compileModule(api,sources,name,work,out,extra)
}

async function compileModule(api, sources, name, work, out, extra) {
  if (extra?.tools?.projection === false || (api.empty && !extra?.componentIndex)) {
    return compileKotlin([...api.files, ...sources], name, work, out, undefined, undefined, extra)
  }
  // The observer runs only on the initial editor declaration pass. Standalone
  // builds, HMR and unsupported K2 releases keep their original compiler path.
  const kmrOutput = extra?.tools?.kotlinVersion==="2.5.0" ? extra.kmrOutput : undefined
  if (kmrOutput) writeFileSync(kmrOutput,sources.join("\n"))
  const plugin = await pluginDir(extra?.tools,false,!!kmrOutput)
  const index = !extra?.discoverOnly && extra?.kind && extra.kind !== "check" && api.context?.projectionModule
    ? join(work, name + ".projections.json") : undefined
  await withInference(api.header, socket =>
    compileKotlin([...api.files, ...sources], name, work, out, plugin, { socket, index, kmrOutput }, extra), api.base, api.context)
  if (index) {
    const libraries = api.context.libraries
    const data = existsSync(index) ? embedProjections(join(out, name + ".klib"), index, name, libraries) : null
    if (extra.perFile) return data
    const settings = extra.tools.compilerOptions
    if (extra.kind !== "klib")
      emitPublicModule(out, name, data, libraries, settings.generateDts, settings.moduleKind,publicValues(api,sources))
  }
  if (api.js && !extra?.discoverOnly) writeFileSync(join(out, "db.mjs"), api.js)
}
