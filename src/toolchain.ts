import { createHash, randomUUID } from "node:crypto"
import { spawnSync } from "node:child_process"
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, delimiter, dirname, join, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { extract } from "tar"
import { runtimeLock, runtimePackage, linkRuntime, workspaceRoots, type RuntimePackage } from "./runtime-packages.js"
import { inspectLibrary, legacyCollectionHierarchies, libraryProjection, libraryRuntime, locate, requireRuntime, uniqueLibraries, verifyRuntimeGraph, type Artifact, type KotlinPackages } from "./packages.js"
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

type Runtime = "auto" | "managed" | "system"
export interface ToolchainOptions {
  kotlin?: string
  ksp?: string
  runtime?: Runtime
  /** Pin the Java executable or the JDK/JRE home for this environment. */
  java?: string
  projectRoot?: string
  coroutines?: boolean
  packages?: KotlinPackages
  platforms?: string[]
  platformLibraries?: Artifact[]
  compilerOptions?: CompilerSettings
  kspOptions?: Record<string, string>
  compilerPluginOptions?: Record<string, Record<string, string>>
  moduleLibraries?: string[]
  perFile?: boolean
  sharedStdlib?: { name: string, version: string, klib: string, layout: string, js: string, manifest: string, digest: string,
    unitCompletion?: boolean, collectionViews?: boolean, managed?: boolean }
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
const kjsVersion: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version
const coroutineRoot = fileURLToPath(new URL("../packages/coroutines/", import.meta.url))
const coroutineArtifacts: Record<string,string> = JSON.parse(readFileSync(join(coroutineRoot,"artifacts.lock.json"),"utf8"))
const core = Object.keys(coroutineArtifacts).find(id => id.startsWith("org.jetbrains.kotlinx:kotlinx-coroutines-core-js:"))
if (!core) throw Error("Missing kotlinx-coroutines-core-js in the kjs artifact lock")
// Exact npm versions, independent of tags and range selection.
export const runtimeVersions = { stdlib:kjsVersion+"-"+nativeVersion, coroutines:kjsVersion+"-"+core.split(":")[2] }
export const cacheRoot = resolve(process.env.KJS_CACHE || join(homedir(), ".cache/kjs/v1"))
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

async function fetchArtifact(url: string): Promise<Buffer> {
  const file = basename(new URL(url).pathname)
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      if (attempt >= 2 || String(error).includes("HTTP 404")) {
        throw new Error(`Cannot download ${file} (${String(error).match(/HTTP \d{3}/)?.[0] ?? "network failure"}). Check connectivity and run kjs setup again.`)
      }
      console.warn(`[kjs] Retrying ${file}`)
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 1000))
    }
  }
}

async function verified(url: string, hash: string) {
  const name = basename(new URL(url).pathname)
  const path = join(cacheRoot, "files", hash, name)
  if (existsSync(path) && sha(readFileSync(path)) === hash) return path
  if (process.env.KJS_OFFLINE === "1") throw new Error("Missing or invalid cached file: " + name + (existsSync(path) ? " (SHA-256 mismatch)" : " (missing)") + ". Run kjs setup online with the same KJS_CACHE.")
  console.log("[kjs] Fetching " + name)
  const bytes = await fetchArtifact(url)
  if (sha(bytes) !== hash) throw new Error("SHA-256 mismatch for " + name + ". Check the artifact source and retry kjs setup.")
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

const javaBin = process.platform === "win32" ? "java.exe" : "java"

// Pin the executable selected by PATH so subsequent compiler processes can
// change their working directory without changing the JVM.
function pathJava() {
  for (const dir of process.env.PATH?.split(delimiter) ?? []) {
    if (!dir) continue
    const file = resolve(dir, javaBin)
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch { /* no executable here */ }
  }
}

function probeJava(java: string, ignoreJavaHome: boolean) {
  // The macOS launcher consults JAVA_HOME itself. Once that installation
  // failed, ask the launcher for its independent default and use it directly.
  const launcher = ignoreJavaHome && process.platform === "darwin" && java === "/usr/bin/java" && !!process.env.JAVA_HOME
  const probe = spawnSync(java, launcher ? ["-XshowSettings:properties","-version"] : ["-version"], {
    encoding:"utf8", timeout:10000, killSignal:"SIGKILL",
    env: launcher ? {...process.env, JAVA_HOME:undefined} : process.env
  })
  if (probe.error || probe.status !== 0) return
  // Most launchers print the banner to stderr. Ignore JVM option notices
  // and secondary build numbers, including those from vendor runtimes.
  const banner = /^(?:openjdk|java)[ \t]+(?:version[ \t]+)?"?(\d+)(?:\.(\d+))?(?=[.\-+_"\s]|$)/im
  const output = probe.stderr + "\n" + probe.stdout
  const match = banner.exec(output)
  if (!match) return
  const major = Number(match[1] === "1" ? match[2] : match[1])
  if (!Number.isSafeInteger(major)) return
  if (launcher) {
    const home = /^[ \t]*java\.home = (.+)$/m.exec(output)?.[1]?.trim()
    if (!home) return
    java = join(home,"bin",javaBin)
    if (!existsSync(java)) return
  }
  return { java, major }
}

function configuredJava(path: string, root: string) {
  if (typeof path !== "string" || !path.trim() || path.includes("\0")) throw Error("Expected a non-empty java path")
  const location = resolve(root,path)
  let executable = location
  if (statSync(location,{throwIfNoEntry:false})?.isDirectory()) {
    executable = join(location,"bin",javaBin)
    if (process.platform === "darwin" && !existsSync(executable)) {
      const bundled = join(location,"Contents/Home/bin",javaBin)
      if (existsSync(bundled)) executable = bundled
    }
  }
  const result = probeJava(executable,true)
  if (!result) throw Error(`Cannot start or identify configured Java at ${executable}. Check the java path and executable permissions (Java ${versions.runtime}+ required).`)
  if (result.major < versions.runtime)
    throw Error(`Configured Java at ${executable} is Java ${result.major}. Java ${versions.runtime}+ required.`)
  return result.java
}

export async function resolveJava(mode: Runtime = "auto", path?: string, root = process.cwd()): Promise<string> {
  if (path !== undefined) return configuredJava(path,root)
  if (mode !== "managed") {
    if (mode !== "auto" && mode !== "system") throw Error("Expected runtime 'auto', 'managed' or 'system'")
    const home = process.env.JAVA_HOME
    const failures: string[] = []
    for (const source of ["JAVA_HOME", "PATH"]) {
      const java = source === "JAVA_HOME" ? home && resolve(home,"bin",javaBin) : pathJava()
      const result = java ? probeJava(java,source === "PATH") : undefined
      if (result && result.major >= versions.runtime) return result.java
      failures.push(source + (result ? " Java " + result.major : " unavailable"))
    }
    if (mode === "system") {
      throw Error(`Cannot start system JRE. Java ${versions.runtime}+ required (${failures.join(", ")}). Set JAVA_HOME or PATH, or select runtime 'auto' and run kjs setup.`)
    }
  }
  const platform = process.platform + "-" + process.arch
  const entry = lock.runtimes[platform]
  if (!entry) throw new Error(`No bundled JRE metadata for ${platform}. Select runtime 'system' and Java ${versions.runtime}+.`)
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
  // Bounds from LanguageVersion.FIRST_SUPPORTED and the last experimental
  // language version in the two pinned Kotlin compiler distributions.
  const min=version==="2.5.0" ? 2 : 0
  const max=version==="2.5.0" ? 7 : 6
  const language=options.compilerOptions?.languageVersion ?? version.split(".").slice(0,2).join(".")
  const api=options.compilerOptions?.apiVersion ?? language
  for (const [key,level,limit] of [["languageVersion",language,max],["apiVersion",api,Number(language.split(".")[1])]] as const) {
    const minor=Number(level.split(".")[1])
    if (!/^2\.\d$/.test(level) || minor<min || minor>limit)
      throw Error(`Kotlin ${version} with languageVersion ${language}: invalid ${key} ${level}. Set compilerOptions.${key} to 2.${min} through 2.${limit}.`)
  }
  if (options.coroutines && (version !== nativeVersion || options.upstreamStdlib || options.compilerOptions?.target === "es5" ||
      (options.platforms && !options.platforms.includes("kotlin")))) {
    throw new Error("coroutines requires the kotlin platform, Kotlin " + nativeVersion + " and the native kjs standard library (ES2015+)")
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

const jvmArtifacts = ["kotlin-compiler-embeddable", "kotlin-build-tools-api", "kotlin-stdlib",
  "kotlin-daemon-embeddable", "kotlin-reflect", "kotlinx-coroutines-core-jvm", "annotations"]

// Build-host tools need the pinned JVM compiler, without bootstrapping the
// JS standard library, KSP, application libraries or the kjs plugin itself.
export async function provisionJvmCompiler() {
  const entries = Object.entries({ ...lock.artifacts, ...lock.compilers[versions.kotlin].artifacts })
  const names = [...jvmArtifacts]
  if (entries.some(([id]) => id.split(":")[1] === "kotlin-script-runtime")) names.push("kotlin-script-runtime")
  const [java, compiler] = await Promise.all([resolveJava(), Promise.all(names.map(name => {
    const matches = entries.filter(([id]) => id.split(":")[1] === name)
    if (matches.length !== 1) throw new Error("Expected one pinned compiler artifact: " + name)
    return mavenArtifact(...matches[0])
  }))])
  return { java, compiler }
}

// These symbols must have exactly one owner in the entire link graph. Build
// them in isolation from the application's plugins, friends and dependencies.
function builtin(java: string, compiler: string[], version: string, module: string, sources: string[],
                 libraries: Artifact[], flags: string[], abi?: string) {
  const cache = join(cacheRoot, "builtins", module, version)
  const key = JSON.stringify([abi, flags, libraries.map(lib=>lib.sha256), sources.map(file=>sha(readFileSync(file)))])
  // Cache built-ins across projects and installs. Strip the source root from
  // serialized paths without letting an installation directory affect the key.
  const base = realpathSync(dirname(sources[0]))
  const dest = join(cache,sha(Buffer.from(key)))
  const path = join(dest, module + ".klib")
  if (!existsSync(path)) {
    mkdirSync(cache, { recursive: true })
    const stage = mkdtempSync(join(cache, "stage-"))
    try {
      const result = spawnSync(java, ["--enable-native-access=ALL-UNNAMED", "-cp", compiler.join(delimiter),
        "org.jetbrains.kotlin.cli.js.K2JSCompiler", "-libraries", libraries.map(lib=>lib.path).join(delimiter),
        "-target", "es2015", "-module-kind", "es", "-ir-output-dir", stage, "-ir-output-name", module, "-Xklib-relative-path-base="+base, ...flags, ...sources], { encoding: "utf8" })
      if (result.error) throw result.error
      if (result.status !== 0) throw new Error("Cannot build " + module + "\n" + result.stdout + result.stderr)
      const output = join(stage, module + ".klib")
      if (abi) requireRuntime(output,abi,true)
      const built = inspectLibrary(output)
      if (built.module !== module) throw new Error("Unexpected kjs module " + built.module)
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
    throw new Error("Corrupt kjs library " + path)
  }
  return lib
}

export async function provisionLibraries(options: ToolchainOptions) {
  const root = options.projectRoot ?? process.cwd()
  const shared = options.sharedStdlib
  const useManaged = (!shared || shared.managed) && (options.kotlin ?? versions.kotlin)===nativeVersion &&
    !options.upstreamStdlib && options.compilerOptions?.target!=="es5" && (options.platforms?.includes("kotlin") ?? true)
  // Bootstrap the source checkout without making the runtime packer fetch
  // the very KLIB it is about to build. Published CLIs always have a lock.
  if (!runtimeLock && !(useManaged && options.projectRoot && (shared?.managed || locate(root,"@evil-kt/kjs")))) return {}
  const load = async (kind:keyof typeof runtimeVersions) => {
    const spec:RuntimePackage = runtimeLock ? runtimeLock[kind] :
      (await import(new URL("../scripts/prepare-stdlib.mjs",import.meta.url).href)).stdlib
    if (spec.name!=="@evil-kt/"+kind || spec.version!==runtimeVersions[kind])
      throw Error("Invalid kjs runtime lock for "+kind)
    return runtimePackage(cacheRoot,root,spec)
  }
  const [stdlib,coroutines] = await Promise.all([useManaged ? load("stdlib") : undefined,
    options.coroutines && runtimeLock ? load("coroutines") : undefined])
  if (stdlib && options.projectRoot) {
    linkRuntime(root,stdlib,!!shared?.managed)
    if (shared?.managed) {
      const app=realpathSync(root)
      const ancestors=workspaceRoots(app)
      const linked=new Set<string>()
      verifyRuntimeGraph(shared,options.packages ?? [], source=>{
        // Node resolves an ESM peer from the physical library, not the
        // symlink in the application's node_modules.
        if (source.startsWith(app+sep)) return
        const base=ancestors.find(dir=>source.startsWith(dir+sep))
        if (!base || linked.has(base)) return
        linkRuntime(base,stdlib,false)
        linked.add(base)
      })
    }
  }
  return {stdlib:stdlib && join(stdlib,"dist/kotlin-stdlib-js.klib"),
    coroutineLibs:coroutines && runtimeLock ? Object.keys(runtimeLock.coroutines.files).filter(name=>name.endsWith(".klib"))
      .map(name=>inspectLibrary(join(coroutines,name))) : undefined}
}

export async function provision(options: ToolchainOptions = {}) {
  validateVersions(options)
  // Fail on a bad pin before provisioning libraries or starting downloads.
  const pinnedJava = options.java === undefined ? undefined : await resolveJava(options.runtime,options.java,options.projectRoot)
  const managed = await provisionLibraries(options)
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
      const pinned = managed.stdlib ?? options.sharedStdlib?.klib
      if (name === "kotlin-stdlib-js" && pinned) {
        const lib = inspectLibrary(pinned)
        const runtime = libraryRuntime(lib.path)
        if (lib.module !== "kotlin" || (native ? runtime.abi !== nativeAbi || runtime.source !== nativeKey : lib.sha256 !== hash))
          throw new Error("Shared stdlib KLIB does not match Kotlin " + kotlinVersion + " / " + stdlibAbi + ". Rebuild the shared runtime.")
        files.set(name, lib.path)
      } else if (name !== "kotlin-stdlib-js" || !native) files.set(name, await mavenArtifact(id, hash))
    }
  }
  const [java] = await Promise.all([pinnedJava ?? resolveJava(options.runtime), ...Array.from({ length: 4 }, download)])
  function get(name: string) {
    const file = files.get(name)
    if (!file) throw new Error("Unknown toolchain artifact: " + name)
    return file
  }
  const compiler = jvmArtifacts.map(get)
  if (files.has("kotlin-script-runtime")) compiler.push(get("kotlin-script-runtime"))
  // The JVM canonicalizes source paths. Match that physical path when
  // computing -Xklib-relative-path-base, including /var -> /private/var
  // on macOS. The downloaded compiler artifacts already created this root.
  const stdlib = native && !options.sharedStdlib && !managed.stdlib
    ? await nativeStdlib(realpathSync(cacheRoot),java,compiler,verified) : get("kotlin-stdlib-js")
  const libs = [...(options.platformLibraries ?? []), ...packages.flatMap(pkg => pkg.libraries),
    ...Object.keys(options.libraries ?? {}).map(key => inspectLibrary(get(key.split(":")[1])))]
  // Resolve the pinned JS dependencies only on demand. Match the whole
  // module graph by KLIB identity, including an existing browser DOM library.
  let coroutineLibs: Artifact[] | undefined
  if (options.coroutines) {
    coroutineLibs = managed.coroutineLibs ?? await Promise.all(Object.entries(coroutineArtifacts).map(async ([id,hash]) =>
      libs.find(lib=>lib.sha256===hash) ?? inspectLibrary(await mavenArtifact(id,hash))))
    libs.push(...coroutineLibs)
  }
  if (options.platforms?.includes("dom") && !libs.some(f => f.sha256 === profile.dom.sha256)) {
    libs.push(inspectLibrary(await mavenArtifact(profile.dom.id, profile.dom.sha256)))
  }
  libs.push(...(options.moduleLibraries ?? []).map(inspectLibrary))
  if (includeStdlib) for (const lib of libs) {
    const { abi, klibAbi } = libraryRuntime(lib.path)
    if (klibAbi) {
      const [major,minor]=klibAbi.split(".").map(Number)
      if (major>2 || major===2 && minor>Number(kotlinVersion.split(".")[1]))
        throw Error(`Incompatible KLIB ${lib.module} requires ABI ${klibAbi}, selected Kotlin ${kotlinVersion}. Rebuild the dependency for this compiler.`)
    }
    if (abi && abi !== stdlibAbi)
      throw Error(`Incompatible KLIB ${lib.module} from ${lib.path} requires stdlib ABI ${abi}, selected ${stdlibAbi}. Rebuild the dependency.`)
    if (!abi && native) {
      const assumptions = legacyCollectionHierarchies(lib)
      if (assumptions.length)
        console.warn(`[kjs] Legacy KLIB ${lib.module} from ${lib.path} may assume ${assumptions.join(", ")}. ` +
          `With ${nativeAbi} the implementations extend JS Array, Map or Set. Rebuild using collection interfaces.`)
    }
  }
  if (includeStdlib && (options.projection !== false || coroutineLibs || libs.some(f => libraryProjection(f.path) || libraryRuntime(f.path).usesRuntime))) {
    const base = inspectLibrary(stdlib)
    const sources = ["JsSignature.kt","Promise.kt","Interop.kt"].map(name=>fileURLToPath(new URL("../tool/"+name, import.meta.url)))
    // A KMP package may ship the standalone annotation KLIB. Keep a single
    // owner for dev.kjs.JsSignature / JsIgnore without an extra compiler run.
    const annotations = libs.find(lib => lib.module === "dev.kjs:kjs-annotations")
    if (!annotations) sources.push(fileURLToPath(new URL("../tool/annotations/Annotations.kt", import.meta.url)))
    const markers = builtin(java, compiler, kotlinVersion, "dev.kjs.runtime", sources,
      annotations ? [base, annotations] : [base], ["-Xallow-kotlin-package"])
    libs.push(markers)
    if (coroutineLibs && !managed.coroutineLibs) {
      const sources = ["Streams.kt","Tasks.kt"].map(name=>join(coroutineRoot,"src",name))
      const bridge = builtin(java, compiler, runtimeVersions.coroutines, "dev.kjs.coroutines", sources,
        [base,markers,...coroutineLibs], ["-Xsuspend-lambda-exporting"], stdlibAbi)
      coroutineLibs.push(bridge)
      libs.push(bridge)
    }
  }
  const classpath = uniqueLibraries([...(includeStdlib ? [inspectLibrary(stdlib)] : []), ...libs]).map(f => f.path)
  const libraries = classpath.filter(f => !includeStdlib || f !== stdlib)
  const ksp: string[] = []
  if (processors.length) {
    ksp.push(...["symbol-processing-aa-embeddable", "symbol-processing-api",
      "symbol-processing-common-deps", "kotlin-stdlib"].map(get))
  }
  return { java, compiler, kotlinVersion, stdlib, stdlibAbi, perFile:options.perFile, sharedStdlib:options.sharedStdlib, coroutineLibs, libraries, classpath, includeStdlib, processors, plugins, ksp, hmr,
    compilerOptions: options.compilerOptions ?? {}, compilerPluginOptions: options.compilerPluginOptions ?? {},
    kspOptions: options.kspOptions ?? {}, friends: options.friends ?? [], projection: options.projection ?? true }
}

export type Toolchain = Awaited<ReturnType<typeof provision>>
