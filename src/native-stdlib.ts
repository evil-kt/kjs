import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { delimiter, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { unzipSync, zipSync } from "fflate"

const dir = fileURLToPath(new URL("../compiler/stdlib/", import.meta.url))
const lock = readFileSync(join(dir, "sources.json"))
const spec: { kotlin: string, abi: string, archive: string, sources: Record<string,string>, layout: Record<string,string[]> } = JSON.parse(lock.toString())
const replacements = ["ArrayList","HashMap","HashSet","LinkedHashMap","LinkedHashSet","NativeKeys","JsCollections","NativeStorage"].map(name=>({
  name, body:readFileSync(join(dir,name+".kt"))
}))
const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex")
export const nativeVersion = spec.kotlin
export const nativeAbi = spec.abi
// Content identity controls caches. ABI identity changes only when binaries
// must be rebuilt, and is checked separately on each downstream KLIB.
export const nativeKey = createHash("sha256").update(lock).update(Buffer.concat(replacements.map(p=>p.body))).update(readFileSync(import.meta.filename))
  .update(readFileSync(new URL("../toolchain.lock.json",import.meta.url))).digest("hex")
export const nativeFile = "kotlin-stdlib-js-" + spec.kotlin + ".klib"

type Download = (url: string, sha256: string) => Promise<string>
async function sources(download: Download) {
  const name = "kotlin-stdlib-js-" + spec.kotlin + "-sources.jar"
  const path = "/maven2/org/jetbrains/kotlin/kotlin-stdlib-js/" + spec.kotlin + "/" + name
  let archive
  try { archive = await download("https://repo.maven.apache.org" + path, spec.archive) }
  catch { archive = await download("https://repo1.maven.org" + path, spec.archive) }
  const files = unzipSync(readFileSync(archive), {filter: f =>
    /^(?:commonMain|jsMain)\/[\w./-]+\.kt$/.test(f.name) &&
    !/^jsMain\/(?:kotlin\/(?:browser|dom)|kotlinx|org\.w3c)\//.test(f.name)})
  // Maven's source archive omits the intermediate KMP source sets and
  // includes the JVM version of Enum. Use the JS compilation's actual inputs.
  const queue = Object.entries(spec.sources)
  async function worker() {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [file, digest] = next
      const url = "https://raw.githubusercontent.com/JetBrains/kotlin/v" + spec.kotlin + "/libraries/stdlib/" + file
      const target = file.replace(/^common-non-jvm\/src\//,"commonNonJvmMain/")
        .replace(/^common-js-wasmjs\/src\//,"webMain/").replace(/^(?:js|jvm)\/builtins\//,"jsMain/kotlin/")
      files[target] = readFileSync(await download(url,digest))
    }
  }
  await Promise.all(Array.from({length:4},worker))
  const collections = "jsMain/kotlin/collections/"
  for (const name of ["InternalHashMap","InternalStringMap","InternalStringLinkedMap"]) {
    if (!files[collections+name+".kt"]) throw Error("Missing original JS "+name)
    delete files[collections+name+".kt"]
  }
  for (const {name,body} of replacements) {
    const file = (name==="NativeStorage"?"commonMain/kotlin/collections/":collections)+name+".kt"
    if (!["NativeKeys","JsCollections","NativeStorage"].includes(name) &&
        !Buffer.from(files[file]).toString().includes("class "+name+"<")) throw Error("Unhandled JS "+name+" source")
    files[file] = body
  }
  // These four types are the regular surface of projected TS collections
  // in kjs. Keep the opt-in requirements on unrelated experimental APIs.
  const views = "jsMain/kotlin/js.collections.kt"
  const declarations = Buffer.from(files[views]).toString()
  const markers = /@ExperimentalJsCollectionsApi\n(?=public external (?:interface|open class) Js(?:Readonly)?(?:Map|Set)<)/g
  if (declarations.match(markers)?.length!==4) throw Error("Unexpected JS Map/Set declarations")
  files[views] = Buffer.from(declarations.replace(markers,""))
  const entryFile = collections+"HashMapEntry.kt"
  const entries = Buffer.from(files[entryFile]).toString()
  const setView = ") : MutableSet<E>, AbstractMutableSet<E>() {"
  if (entries.split(setView).length!==3) throw Error("Unexpected Map keys/entries views")
  files[entryFile] = Buffer.from(entries.replaceAll(setView,setView+
    "\n    override fun equals(other: Any?): Boolean = nativeSetEquals(this, other)"))
  // Empty factories also need real Map/Set slots. Allocate a sealed result
  // per call so even an explicit prototype bypass cannot poison a singleton.
  for (const [name,from,to] of [
    ["Maps","@Suppress(\"UNCHECKED_CAST\") (EmptyMap as Map<K, V>)","buildMap<K, V> {}"],
    ["Sets","emptySet(): Set<T> = EmptySet","emptySet(): Set<T> = buildSet<T> {}"]
  ]) {
    const file = "commonMain/kotlin/collections/"+name+".kt"
    const text = Buffer.from(files[file]).toString()
    if (text.split(from).length !== 2) throw Error("Cannot patch "+file)
    files[file] = Buffer.from(text.replace(from,to))
  }
  // Preserve the public interface types. A binary type-use annotation lets
  // FIR distinguish an inferred factory result from an arbitrary Map/Set.
  for (const file of ["commonMain/kotlin/collections/Maps.kt","commonMain/kotlin/collections/Sets.kt",
    "jsMain/kotlin/collectionJs.kt","commonMain/generated/_Arrays.kt",
    "commonMain/generated/_Collections.kt","commonMain/generated/_Sequences.kt"]) {
    const code = Buffer.from(files[file]).toString()
    const marked = code.replace(
      /^(public [^\n]*?fun [^\n]*?\b(?:emptyMap|emptySet|mutableMapOf|mutableSetOf|mapOf|setOf|setOfNotNull|buildMap|buildSet|to(?:Mutable)?(?:Map|Set))\([^\n]*?\): )((?:Mutable)?(?:Map|Set)<)/gm,
      "$1@kotlin.collections.JsNativeStorage $2")
    if (marked===code) throw Error("Missing JS collection factory signatures in "+file)
    files[file] = Buffer.from(marked)
  }
  const typeChecks = "jsMain/runtime/typeCheckUtils.kt"
  let code = Buffer.from(files[typeChecks]).toString()
  for (const [from,to] of [
    ["return isJsArray(obj) && !", "return isJsArray(obj) && obj !is List<*> && !"],
    ["isJsArray(o) || arrayBufferIsView(o)", "(isJsArray(o) && o !is List<*>) || arrayBufferIsView(o)"]
  ]) {
    if (code.split(from).length !== 2) throw Error("Cannot patch " + typeChecks + " for Kotlin " + spec.kotlin)
    code = code.replace(from,to)
  }
  files[typeChecks] = Buffer.from(code)
  return files
}

// Reproduce upstream source roots. The IR linker orders static initialization
// by file path. Sorting Maven's flattened paths puts Duration before Long.
function upstreamPath(source: string) {
  const path = source.slice(source.indexOf("/")+1)
  if (source.startsWith("commonNonJvmMain/")) return "common-non-jvm/src/" + path
  if (source.startsWith("webMain/")) return "common-js-wasmjs/src/" + path
  if (source.startsWith("commonMain/")) {
    for (const dir of ["common/src","unsigned/src"]) if (spec.layout[dir].includes(path)) return dir + "/" + path
    return "src/" + path
  }
  if (spec.layout["src/js-builtin-sources"].includes(path)) return "build/src/js-builtin-sources/" + path
  if (spec.layout["js/builtins"].includes(path.slice("kotlin/".length)) && path.startsWith("kotlin/"))
    return "js/builtins/" + path.slice("kotlin/".length)
  return (path.startsWith("runtime/") ? "js/" : "js/src/") + path
}

function compile(files: Record<string,Uint8Array>, root: string, java: string, compiler: string[]) {
  const args: string[] = []
  const paths = new Map(Object.keys(files).map(file => [upstreamPath(file), file]))
  if (paths.size !== 430 || paths.size !== Object.keys(files).length) throw Error("Unexpected Kotlin/JS source set")
  for (const path of [...paths.keys()].sort()) {
    const file = paths.get(path)!
    if (file.split("/").includes("..") || !/^(?:commonMain|commonNonJvmMain|webMain|jsMain)\/[\w/.-]+\.kt$/.test(file))
      throw Error("Unexpected stdlib source " + file)
    const target = join(root,path)
    mkdirSync(dirname(target),{recursive:true})
    writeFileSync(target,files[file])
    args.push("-Xfragment-sources=" + file.split("/")[0] + ":" + path, path)
  }
  writeFileSync(join(root,"sources.txt"),args.join("\n")+"\n")
  const result = spawnSync(java,["--enable-native-access=ALL-UNNAMED","-cp",compiler.join(delimiter),
    "org.jetbrains.kotlin.cli.js.K2JSCompiler","-ir-output-dir",root,"-ir-output-name","kotlin-kotlin-stdlib",
    "-Xir-module-name=kotlin","-Xir-per-module-output-name=kotlin-kotlin-stdlib","-target","es2015","-module-kind","es",
    "-Xallow-kotlin-package","-Xmulti-platform","-Xstdlib-compilation","-Xklib-relative-path-base="+root,
    "-Xexpect-actual-classes","-Xdont-warn-on-error-suppression","-Xcollection-literals","-Xcompanion-blocks",
    "-Xexplicit-context-arguments","-Xcontext-sensitive-resolution","-Xname-based-destructuring=complete",
    "-XXLanguage:+AllowAnyAsAnActualTypeForExpectInterface","-Xreturn-value-checker=full",
    "-opt-in=kotlin.ExperimentalMultiplatform","-opt-in=kotlin.contracts.ExperimentalContracts",
    "-Xfragments=commonMain,webMain,commonNonJvmMain,jsMain",
    "-Xfragment-refines=webMain:commonMain,commonNonJvmMain:commonMain,jsMain:webMain,jsMain:commonNonJvmMain",
    "@sources.txt"],{ cwd:root, encoding:"utf8", maxBuffer:4*1024*1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error("Cannot build the kjs standard library\n"+result.stdout+result.stderr)
  const entries = unzipSync(readFileSync(join(root,"kotlin-kotlin-stdlib.klib")))
  const manifest = Buffer.from(entries["default/manifest"]).toString().trimEnd()
  if (!/^unique_name=kotlin$/m.test(manifest) || !/^jsOutputName=kotlin-kotlin-stdlib$/m.test(manifest) ||
      !manifest.split("\n").includes("compiler_version="+spec.kotlin)) throw Error("Invalid kjs standard library manifest")
  entries["default/manifest"] = Buffer.from(manifest+"\nkjs_stdlib_abi="+spec.abi+"\nkjs_stdlib_source="+nativeKey+"\n")
  return zipSync(entries,{mtime:new Date(2000,0,1)})
}

function cached(dir: string) {
  const klib = join(dir,nativeFile), stamp = join(dir,"sha256")
  if (!existsSync(klib) || !existsSync(stamp)) return
  if (readFileSync(stamp,"utf8") !== hash(readFileSync(klib))) throw Error("Corrupt kjs standard library in "+dir)
  return klib
}

export async function nativeStdlib(cache: string, java: string, compiler: string[], download: Download) {
  const base = join(cache,"kotlin-js",spec.kotlin)
  const dest = join(base,nativeKey)
  // Prepack may rotate the packaged files while an older FIR/IR session
  // still has the library open. Use the immutable content-addressed copy
  // for every compiler, even on first use of a local npm installation.
  const existing = cached(dest)
  if (existing) return existing
  mkdirSync(base,{recursive:true})
  const work = mkdtempSync(join(base,"stage-"))
  try {
    const packed = cached(join(dir,"dist",nativeKey))
    const klib = packed ? readFileSync(packed) : compile(await sources(download),work,java,compiler)
    const output = join(work,"output")
    mkdirSync(output)
    writeFileSync(join(output,nativeFile),klib)
    writeFileSync(join(output,"sha256"),hash(klib))
    try { renameSync(output,dest) }
    catch (error) { if (!cached(dest)) throw error }
    return join(dest,nativeFile)
  } finally { rmSync(work,{recursive:true,force:true}) }
}
