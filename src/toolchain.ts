import { createHash, randomUUID } from "node:crypto"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, delimiter, dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { extract } from "tar"
import { inspectLibrary, legacyCollectionHierarchies, libraryProjection, libraryRuntime, uniqueLibraries, type Artifact, type KotlinPackages } from "./packages.js"
import { nativeAbi, nativeKey, nativeStdlib, nativeVersion } from "./native-stdlib.js"

export interface CompilerSettings {
  version?: string
  languageVersion?: string
  apiVersion?: string
  moduleKind?: string
  target?: string
  main?: "call" | "noCall"
  sourceMap?: boolean
  generateDts?: boolean
  optIn?: string[]
  freeCompilerArgs?: string[]
}

type Runtime = "managed" | "system"
export interface ToolchainOptions {
  kotlin?: string
  ksp?: string
  runtime?: Runtime
  packages?: KotlinPackages
  platforms?: string[]
  platformLibraries?: Artifact[]
  compilerOptions?: CompilerSettings
  kspOptions?: Record<string, string>
  compilerPluginOptions?: Record<string, Record<string, string>>
  moduleLibraries?: string[]
  sharedStdlib?: { name: string, version: string, klib: string, layout: string, js: string, manifest: string, digest: string,
    unitCompletion?: boolean }
  friends?: string[]
  projection?: boolean
  /** Only for compiler comparison fixtures. Normal builds select by target. */
  upstreamStdlib?: boolean
  /** Additional JS libraries as "group:artifact:version": "<sha256>". */
  libraries?: Record<string, string>
}
const lock: {
  versions: { kotlin: string, ksp: string, runtime: number }
  compilers: Record<string, { dom: { id: string, sha256: string }, artifacts: Record<string, string> }>
  runtimes: Record<string, { url: string, sha256: string }>
  artifacts: Record<string, string>
} = JSON.parse(readFileSync(new URL("../toolchain.lock.json", import.meta.url), "utf8"))
export const versions = lock.versions
export const cacheRoot = resolve(process.env.KJS_CACHE || join(homedir(), ".cache/kjs/v1"))
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

async function fetchArtifact(url: string): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      if (attempt >= 2 || String(error).includes("HTTP 404")) {
        throw new Error(`Cannot download ${url}: ${error}`, { cause: error })
      }
      console.warn(`[kjs] Retrying ${basename(url)}`)
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 1000))
    }
  }
}

async function verified(url: string, hash: string) {
  const name = basename(new URL(url).pathname)
  const path = join(cacheRoot, "files", hash, name)
  if (existsSync(path) && sha(readFileSync(path)) === hash) return path
  if (process.env.KJS_OFFLINE === "1") throw new Error("Missing or invalid cached file: " + name)
  console.log("[kjs] Fetching " + name)
  const bytes = await fetchArtifact(url)
  if (sha(bytes) !== hash) throw new Error("SHA-256 mismatch for " + name)
  mkdirSync(dirname(path), { recursive: true })
  const temp = path + "." + randomUUID()
  try {
    writeFileSync(temp, bytes, { flag: "wx" })
    renameSync(temp, path)
  } finally {
    rmSync(temp, { force: true })
  }
  return path
}

async function runtime(mode: Runtime) {
  if (mode === "system") return process.env.JAVA_HOME ? join(process.env.JAVA_HOME, "bin/java") : "java"
  if (mode !== "managed") throw new Error("Expected runtime 'managed' or 'system'")
  const platform = process.platform + "-" + process.arch
  const entry = lock.runtimes[platform]
  if (!entry) throw new Error(`No bundled JRE metadata for ${platform}. Select runtime 'system' and JDK 21.`)
  const dest = join(cacheRoot, "jre", entry.sha256)
  const bin = process.platform === "darwin" ? "Contents/Home/bin/java" : "bin/java"
  const java = join(dest, bin)
  if (existsSync(java)) return java
  const archive = await verified(entry.url, entry.sha256)
  mkdirSync(dirname(dest), { recursive: true })
  const temp = mkdtempSync(dest + "-")
  try {
    await extract({ file: archive, cwd: temp, strip: 1, strict: true })
    if (!existsSync(join(temp, bin))) throw new Error("Missing java executable in " + archive)
    try { renameSync(temp, dest) }
    catch (e) { if (!existsSync(java)) throw e }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return java
}

export function validateVersions(options: ToolchainOptions, host?: string) {
  const version = options.kotlin ?? host ?? versions.kotlin
  if (typeof version !== "string" || !Object.hasOwn(lock.compilers, version) || (host && host !== version)) {
    throw new Error(`Unsupported kotlin version ${version}. Expected ${host ?? Object.keys(lock.compilers).join(" or ")}.`)
  }
  if (options.ksp !== undefined && options.ksp !== versions.ksp) {
    throw new Error(`Unsupported ksp version ${options.ksp}. Expected ${versions.ksp}.`)
  }
}

export function mavenArtifact(id: string, hash: string) {
  const [group, artifact, version, ext] = id.split(":")
  const filename = `${artifact}-${version}.${ext}`
  const path = [group.replaceAll(".", "/"), artifact, version, filename].join("/")
  return verified("https://repo.maven.apache.org/maven2/" + path, hash)
}

// These symbols must have exactly one owner in the entire link graph. Never
// compile the marker source with a user's plugins, friends or dependencies.
function markers(java: string, compiler: string[], stdlib: string, version: string) {
  const sources = ["JsSignature.kt","Promise.kt","Interop.kt"].map(name=>fileURLToPath(new URL("../tool/"+name, import.meta.url)))
  const module = "dev.kjs.runtime"
  const cache = join(cacheRoot, "markers", version)
  const dest = join(cache, sha(Buffer.concat([...sources.map(path=>readFileSync(path)),Buffer.from(inspectLibrary(stdlib).sha256)])))
  const path = join(dest, module + ".klib")
  if (!existsSync(path)) {
    mkdirSync(cache, { recursive: true })
    const stage = mkdtempSync(join(cache, "stage-"))
    try {
      const result = spawnSync(java, ["--enable-native-access=ALL-UNNAMED", "-cp", compiler.join(delimiter),
        "org.jetbrains.kotlin.cli.js.K2JSCompiler", "-libraries", stdlib, "-target", "es2015", "-module-kind", "es",
        "-ir-output-dir", stage, "-ir-output-name", module, "-Xallow-kotlin-package", ...sources], { encoding: "utf8" })
      if (result.error) throw result.error
      if (result.status !== 0) throw new Error("Cannot build kjs markers\n" + result.stdout + result.stderr)
      const built = inspectLibrary(join(stage, module + ".klib"))
      if (built.module !== module) throw new Error("Unexpected kjs marker module " + built.module)
      writeFileSync(join(stage, "sha256"), built.sha256)
      // Another project/IDE may win the same first-use race.
      try { renameSync(stage, dest) }
      catch (error) { if (!existsSync(path)) throw error }
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  const lib = inspectLibrary(path)
  if (lib.module !== module || lib.sha256 !== readFileSync(join(dest, "sha256"), "utf8")) {
    throw new Error("Corrupt kjs marker library " + path)
  }
  return lib
}

export async function provision(options: ToolchainOptions = {}) {
  validateVersions(options)
  const packages = options.packages ?? []
  const kotlinVersion = options.kotlin ?? versions.kotlin
  const includeStdlib = options.platforms?.includes("kotlin") ?? true
  const native = includeStdlib && kotlinVersion === nativeVersion && !options.upstreamStdlib && options.compilerOptions?.target !== "es5"
  const stdlibAbi = native ? nativeAbi : "kotlin-js-" + kotlinVersion
  const profile = lock.compilers[kotlinVersion]
  const processors = packages.flatMap(pkg => pkg.processors.map(f => f.path))
  const plugins = packages.flatMap(pkg => pkg.compilerPlugins.map(f => f.path))
  const hmr = packages.find(pkg => pkg.hmr)?.hmr
  const artifacts = Object.entries({ ...lock.artifacts, ...profile.artifacts }).filter(([key]) =>
    processors.length || !key.startsWith("com.google.devtools.ksp:"))
  for (const [key, hash] of Object.entries(options.libraries ?? {})) {
    if (!/^[\w.-]+:[\w.-]+:[\w.-]+$/.test(key) || key.includes("..") || !/^[a-f0-9]{64}$/.test(hash)) {
      throw new Error("Expected a Maven coordinate with a pinned SHA-256: " + key)
    }
    artifacts.push([key + ":klib", hash])
  }
  const files = new Map<string, string>()
  const names = new Set<string>()
  for (const [id] of artifacts) {
    const name = id.split(":")[1]
    if (names.has(name)) throw new Error("Duplicate artifact name: " + name)
    names.add(name)
  }
  const queue = [...artifacts]
  async function download() {
    for (let pair = queue.shift(); pair; pair = queue.shift()) {
      const [id, hash] = pair
      const name = id.split(":")[1]
      if (name === "kotlin-stdlib-js" && options.sharedStdlib) {
        const lib = inspectLibrary(options.sharedStdlib.klib)
        const runtime = libraryRuntime(lib.path)
        if (lib.module !== "kotlin" || (native ? runtime.abi !== nativeAbi || runtime.source !== nativeKey : lib.sha256 !== hash))
          throw new Error("npm stdlib KLIB does not match Kotlin " + kotlinVersion + " / " + stdlibAbi + ". Rebuild the shared runtime.")
        files.set(name, lib.path)
      } else if (name !== "kotlin-stdlib-js" || !native) files.set(name, await mavenArtifact(id, hash))
    }
  }
  const [java] = await Promise.all([runtime(options.runtime ?? "system"), ...Array.from({ length: 4 }, download)])
  function get(name: string) {
    const file = files.get(name)
    if (!file) throw new Error("Unknown toolchain artifact: " + name)
    return file
  }
  const compiler = ["kotlin-compiler-embeddable", "kotlin-build-tools-api", "kotlin-stdlib",
    "kotlin-daemon-embeddable", "kotlin-reflect", "kotlinx-coroutines-core-jvm", "annotations"].map(get)
  if (files.has("kotlin-script-runtime")) compiler.push(get("kotlin-script-runtime"))
  const stdlib = native && !options.sharedStdlib ? await nativeStdlib(cacheRoot,java,compiler,verified) : get("kotlin-stdlib-js")
  const libs = [...(options.platformLibraries ?? []), ...packages.flatMap(pkg => pkg.libraries),
    ...Object.keys(options.libraries ?? {}).map(key => inspectLibrary(get(key.split(":")[1])))]
  if (options.platforms?.includes("dom") && !libs.some(f => f.sha256 === profile.dom.sha256)) {
    libs.push(inspectLibrary(await mavenArtifact(profile.dom.id, profile.dom.sha256)))
  }
  libs.push(...(options.moduleLibraries ?? []).map(inspectLibrary))
  if (includeStdlib) for (const lib of libs) {
    const { abi } = libraryRuntime(lib.path)
    if (abi && abi !== stdlibAbi)
      throw Error(`Incompatible KLIB ${lib.module} from ${lib.path} requires stdlib ABI ${abi}, selected ${stdlibAbi}. Rebuild the dependency.`)
    if (!abi && native) {
      const assumptions = legacyCollectionHierarchies(lib)
      if (assumptions.length)
        console.warn(`[kjs] Legacy KLIB ${lib.module} from ${lib.path} may assume ${assumptions.join(", ")}. ` +
          `With ${nativeAbi} the implementations extend JS Array, Map or Set. Rebuild using collection interfaces.`)
    }
  }
  if (includeStdlib && (options.projection !== false || libs.some(f => libraryProjection(f.path) || libraryRuntime(f.path).usesRuntime))) {
    libs.push(markers(java, compiler, stdlib, kotlinVersion))
  }
  const classpath = uniqueLibraries([...(includeStdlib ? [inspectLibrary(stdlib)] : []), ...libs]).map(f => f.path)
  const libraries = classpath.filter(f => !includeStdlib || f !== stdlib)
  const ksp: string[] = []
  if (processors.length) {
    ksp.push(...["symbol-processing-aa-embeddable", "symbol-processing-api",
      "symbol-processing-common-deps", "kotlin-stdlib"].map(get))
  }
  return { java, compiler, kotlinVersion, stdlib, stdlibAbi, sharedStdlib:options.sharedStdlib, libraries, classpath, includeStdlib, processors, plugins, ksp, hmr,
    compilerOptions: options.compilerOptions ?? {}, compilerPluginOptions: options.compilerPluginOptions ?? {},
    kspOptions: options.kspOptions ?? {}, friends: options.friends ?? [], projection: options.projection ?? true }
}

export type Toolchain = Awaited<ReturnType<typeof provision>>
