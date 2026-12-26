import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { compileKotlin, compilePlugin, kotlinVersion, stockCompiler } from "../lib/kotlin.js"
import { cacheRoot, provision } from "../lib/toolchain.js"
import { withInference } from "./service.mjs"
import { embedProjections } from "./klib.mjs"
import { publicModule } from "./declarations.mjs"
import { linkSharedStdlib } from "./stdlib.mjs"
import { emitFiles, indexSources } from "./file-modules.mjs"

// Run before the application's own TS check and before committing the output
// directory. An invalid public contract must not replace a working module.
export function emitPublicModule(out, name, index, libraries, generateDts = true, moduleKind="es") {
  if (!index && !libraries?.length) return
  const jsFile = join(out, name + (moduleKind==="es" ? ".mjs" : ".js"))
  const dtsFile = join(out, name + (moduleKind==="es" ? ".d.mts" : ".d.ts"))
  const js = readFileSync(jsFile, "utf8")
  const types = generateDts && existsSync(dtsFile) ? readFileSync(dtsFile, "utf8") : undefined
  const result = publicModule(js, types, index, libraries, undefined, moduleKind)
  if (js !== result.js) writeFileSync(jsFile, result.js)
  if (types !== result.types) writeFileSync(dtsFile, result.types)
}

const service = "META-INF/services/org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar"

export async function pluginDir(tools, runner = false) {
  const sources = runner ? ["Incremental.kt", "Resident.kt", "FileEmitter.kt", "FirWorkspace.kt", "Contract.kt", "SourceAbi.kt", "MemberHmr.kt"].map(file => join(import.meta.dirname, "../compiler/dev", file)) :
    readdirSync(join(import.meta.dirname, "../compiler/fir")).filter(f => f.endsWith(".kt")).sort().map(file =>
      join(import.meta.dirname, "../compiler/fir", file))
  if (stockCompiler && (tools?.kotlinVersion ?? kotlinVersion)!=="2.5.0")
    throw Error("KJS_STOCK_COMPILER requires Kotlin 2.5.0")
  if (runner) sources.push(join(import.meta.dirname,"../compiler/backend/Backend.kt"))
  if (runner || stockCompiler) sources.push(join(import.meta.dirname,"../compiler/cli/Frontend.kt"))
  if (!runner && stockCompiler) for (const file of ["Standalone.kt","ImportPhase.kt","CompilerMessages.kt"]) sources.push(join(import.meta.dirname,"../compiler/cli",file))
  if (!runner && !stockCompiler) sources.push(join(import.meta.dirname, "../compiler/overlay/Overlay.kt"))
  const hash = createHash("sha256").update(tools?.kotlinVersion ?? kotlinVersion)
  for (const file of sources) hash.update(readFileSync(file))
  const cache = join(cacheRoot, "plugins")
  mkdirSync(cache, { recursive: true })
  const dest = join(cache, (runner ? "runner-" : "plugin-") + hash.digest("hex").slice(0, 20))
  const marker = join(dest, runner ? "dev/kjs/dev/IncrementalKt.class" : service)
  if (existsSync(marker)) return dest
  const temp = mkdtempSync(join(cache, "plugin-stage-"))
  try {
    await compilePlugin(sources, temp, tools)
    if (!runner) {
      mkdirSync(join(temp, "META-INF/services"), { recursive: true })
      if (stockCompiler) {
        writeFileSync(join(temp,"META-INF/services/dev.kjs.cli.Frontend"),"dev.kjs.query.StandaloneFrontend\n")
      } else {
        const {java,compiler} = tools ?? await provision()
        execFileSync(java, ["-cp", [temp,...compiler].join(delimiter), "dev.kjs.compiler.OverlayKt", join(temp,"overlay")])
      }
      writeFileSync(join(temp, service), "dev.kjs.query.QueryCliRegistrar\ndev.kjs.query.JsFileRegistrar\n")
    }
    try { renameSync(temp, dest) }
    catch (error) { if (!existsSync(marker)) throw error }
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
    emitFiles({split,out,name,runtime,index,libraries:api.context?.libraries,types:extra.tools.compilerOptions.generateDts,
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
  const plugin = await pluginDir(extra?.tools)
  const index = !extra?.discoverOnly && extra?.kind && extra.kind !== "check" && api.context?.projectionModule
    ? join(work, name + ".projections.json") : undefined
  await withInference(api.header, socket =>
    compileKotlin([...api.files, ...sources], name, work, out, plugin, { socket, index }, extra), api.base, api.context)
  if (index) {
    const libraries = api.context.libraries
    const data = existsSync(index) ? embedProjections(join(out, name + ".klib"), index, name, libraries) : null
    if (extra.perFile) return data
    const settings = extra.tools.compilerOptions
    if (extra.kind !== "klib")
      emitPublicModule(out, name, data, libraries, settings.generateDts, settings.moduleKind)
  }
  if (api.js && !extra?.discoverOnly) writeFileSync(join(out, "db.mjs"), api.js)
}
