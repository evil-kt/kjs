import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { delimiter, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"
import { compilePlugin } from "../../lib/kotlin.js"
import { cacheRoot, provision } from "../../lib/toolchain.js"
import { npmCli } from "../../lib/runtime-packages.js"
import { nativeAbi, nativeKey } from "../../lib/native-stdlib.js"
import { treeShakeableStdlib } from "./tree-shaking.mjs"

const here = import.meta.dirname
const root = resolve(here, "../..")
const read = file => readFileSync(file, "utf8")
const sha = file => createHash("sha256").update(readFileSync(file)).digest("hex")
const manifest = JSON.parse(read(join(here,"package.json")))
const spec = manifest.kjsStdlib
const filename = "evil-kt-stdlib-" + manifest.version + ".tgz"
const linker = ["StdlibLink.kt",
  "../../compiler/backend/JsPipeline.kt","../../compiler/backend/CoroutineInterop.kt","../../compiler/backend/RuntimeCalls.kt"]

async function build(work) {
  const tools = await provision({ kotlin:spec.kotlin, runtime:process.platform==="win32" ? "system" : "managed", projection:false })
  const classes = join(work,"classes")
  await compilePlugin(linker.map(file=>join(here,file)),classes,tools)
  const run = (cp, main, args) => execFileSync(tools.java, [
    "--enable-native-access=ALL-UNNAMED", "-cp", [...tools.compiler,...cp].join(delimiter), main, ...args
  ], {stdio:"inherit"})
  const flags = ["-target",spec.target,"-module-kind","es"]
  const client = join(work,"client"), out = join(work,"linked")
  run([], "org.jetbrains.kotlin.cli.js.K2JSCompiler", [...flags, "-ir-output-name","stdlib-layout","-ir-output-dir",client,
    "-Xklib-relative-path-base="+here,
    "-libraries",tools.stdlib,join(here,"Exports.kt")])
  const layout = join(client,"stdlib-layout.klib")
  // Include the stdlib as the root, so lazy deserialization doesn't drop
  // definitions based on a particular producer. Keep the stable Kotlin ABI
  // and let the application's JS bundler eliminate unused declarations.
  run([classes], "dev.kjs.stdlib.StdlibLinkKt", [...flags, "-ir-output-name","stdlib","-ir-output-dir",out,
    "-Xir-produce-js","-Xir-per-module","-Xgenerate-dts","-main","noCall",
    "-libraries",layout,"-Xinclude="+tools.stdlib])
  const dir = join(work,"package")
  mkdirSync(join(dir,"dist"),{recursive:true})
  const entry = manifest.exports["."]
  const js = join(dir,entry.import)
  const raw = join(work,"reference.mjs")
  renameSync(join(out,"kotlin-kotlin-stdlib.mjs"),raw)
  const { code, stats, getters } = treeShakeableStdlib(read(raw))
  writeFileSync(js,code)
  const fileEntry = manifest.exports["./per-file"]
  const fileJs = join(dir,fileEntry)
  writeFileSync(fileJs,[
    'export * from "./stdlib.mjs"',
    'import { '+getters.map((n,i)=>n+" as C"+i).join(", ")+' } from "./stdlib.mjs"',
    ...getters.map((n,i)=>"export function "+n+"() { return C"+i+" }"),""
  ].join("\n"))
  cpSync(tools.stdlib,join(dir,spec.klib))
  cpSync(layout, join(dir,spec.layout))
  const file = ts.createSourceFile("stdlib.d.mts",read(join(out,"stdlib.d.mts")),ts.ScriptTarget.Latest,true)
  const declarations = file.statements.filter(s => s.name?.text !== "__kjsStdlibPairLayout" && s.name?.text !== "KtSingleton")
    .map(s=>s.getFullText(file)).join("").trim()
  if (file.parseDiagnostics.length || !declarations.includes("class Pair<")) throw Error("No exported Pair declaration")
  writeFileSync(join(dir,entry.types),declarations+"\n")
  const original = await import(pathToFileURL(raw))
  const runtime = await import(pathToFileURL(js))
  const fileRuntime = await import(pathToFileURL(fileJs))
  if (!getters.length || getters.some(n=>fileRuntime[n]() !== runtime[n]))
    throw Error("Per-file class adapters must preserve runtime identity")
  const symbols = Object.keys(runtime)
  if (symbols.length < 1000 || symbols.length !== Object.keys(original).length ||
      symbols.some(k=>!Object.hasOwn(original,k) || typeof original[k] !== typeof runtime[k]) ||
      new runtime.Pair("test",1).first !== "test")
    throw Error("Kotlin/JS runtime export generation failed")
  console.log("[stdlib]",spec.kotlin, symbols.length,"ESM exports",stats)
  const integrity = Object.fromEntries([spec.klib,spec.layout,entry.import,entry.types,fileEntry].map(f=>[f,sha(join(dir,f))]))
  writeFileSync(join(dir,"package.json"),JSON.stringify({...manifest,kjsStdlib:{...spec,
    abi:nativeAbi,source:nativeKey,unitCompletion:1,integrity}},null,2)+"\n")
  for (const file of ["NOTICE","README.md"]) cpSync(join(here,file),join(dir,file))
  cpSync(join(root,"LICENSE"),join(dir,"LICENSE"))
  return dir
}

// The archive depends on the compiler and the runtime sources, never on an
// application or a list of imports collected from other packages.
const hash = createHash("sha256").update(nativeKey)
for (const name of ["pack.mjs","tree-shaking.mjs","package.json",...linker,"Exports.kt","NOTICE","README.md",
  "../../LICENSE","../../toolchain.lock.json","../../lib/kotlin.js","../../lib/toolchain.js"]) {
  hash.update(sha(join(here,name)))
}
const cache = join(cacheRoot,"stdlib")
const dest = join(cache,hash.digest("hex"))
export async function stdlibBuild(force = false) {
  mkdirSync(cache,{recursive:true})
  if (!existsSync(dest) || force) {
    const work = mkdtempSync(join(cache,"build-"))
    try {
      const dir = await build(work)
      const next = join(work,"publish")
      mkdirSync(next)
      renameSync(join(work,"reference.mjs"),join(next,"reference.mjs"))
      renameSync(dir,join(next,"package"))
      if (force && existsSync(dest)) renameSync(dest,join(work,"previous"))
      try { renameSync(next,dest) }
      catch (error) { if (!existsSync(dest)) throw error }
    } finally { rmSync(work,{recursive:true,force:true}) }
  }
  return join(dest,"package")
}

// Only the compatibility fixtures need the old standalone npm archive.
if (process.argv[1] && resolve(process.argv[1])===import.meta.filename) {
  const dir = await stdlibBuild(process.argv.includes("--force"))
  const output = resolve(process.argv.slice(2).find(s=>!s.startsWith("--")) ?? join(root,"release"))
  mkdirSync(output,{recursive:true})
  const cli=npmCli()
  const args=["pack","--ignore-scripts","--pack-destination",output]
  execFileSync(cli ? process.execPath : "npm",cli ? [cli,...args] : args,{cwd:dir,stdio:["ignore","ignore","inherit"]})
  if (process.argv.includes("--reference")) cpSync(join(dest,"reference.mjs"),join(output,"reference.mjs"))
  console.log("[stdlib]",filename)
}
