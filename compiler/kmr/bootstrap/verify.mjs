import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { unzipSync, zipSync } from "fflate"
import { buildModule } from "./inputs.mjs"

const root = resolve(import.meta.dirname, "..")
const build = join(root, "build")
const seed = join(build, "compiler")
const frontend = join(root, "frontend/build/jsFrontend")
const target = join(build, "bootstrap-js")
const digest = bytes => createHash("sha256").update(bytes).digest("hex")
const sha = path => digest(readFileSync(path))
const list = dir => readdirSync(dir, {recursive:true, withFileTypes:true})
  .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(dir.length+1)).sort()
const manifest = dir => Object.fromEntries(list(dir).map(file => [file,sha(join(dir,file))]))
const zip = files => zipSync(files, {mtime:new Date(2000,0,1), level:6})

function assemble(dir) {
  mkdirSync(dir, {recursive:true})
  for (const file of ["NOTICE", "LICENSE", "THIRD_PARTY_NOTICES.md", "README.md", "kmr-backend.mjs",
    "kjs-kmr-cli.mjs", "stdlib-headers.klib"]) cpSync(join(seed, file),join(dir,file))
  for (const file of ["kjs-kmr.mjs","rebuild.mjs","inputs.mjs","parse.mjs"]) cpSync(join(import.meta.dirname,file),join(dir,file))
  cpSync(join(root,"src/commonMain/kotlin"), join(dir,"source"), {recursive:true})
  cpSync(join(frontend,"parser"),join(dir,"parser"),{recursive:true})
  cpSync(join(root,"syntax-runtime/build/runtime"),join(dir,"syntax"),{recursive:true})
  cpSync(join(frontend,"support"),join(dir,"support"),{recursive:true})
  cpSync(join(import.meta.dirname,"SupportApi.kt"),join(dir,"support/SupportApi.kt"))
  cpSync(join(frontend,"kmr"),join(dir,"kmr"),{recursive:true})
  cpSync(join(frontend,"headers"),join(dir,"headers"),{recursive:true})
  // None of the producers' serialized IR or compiled bodies enter the classpath.
  for (const file of list(join(frontend, "libraries"))) {
    const data = unzipSync(readFileSync(join(frontend,"libraries",file)), {
      filter: entry => entry.name === "default/manifest" || entry.name.endsWith(".knm")
    })
    assert.ok(data["default/manifest"], file)
    writeFileSync(join(dir,"headers",file),zip(data))
  }
  for (const name of list(join(dir,"headers"))) {
    const entries = Object.keys(unzipSync(readFileSync(join(dir,"headers",name))))
    assert.ok(entries.every(k => k.endsWith("/") || k === "default/manifest" || k.endsWith(".knm")), name)
  }
  assert.ok(list(dir).every(f => !/\.(wasm|jar|class)$/.test(f)))
}

function isolated(dir, entry, args=[]) {
  // Each generation has read-only access to its own files. It cannot read
  // the seed, the preceding compiler, or the output from any other stage.
  return execFileSync(process.execPath, ["--no-expose-wasm", "--experimental-permission",
    "--allow-fs-read=" + dir, join(dir,entry), ...args],
    { cwd:dir, env:{PATH:"/nonexistent"}, stdio:["ignore","pipe","pipe"], maxBuffer:32*1024*1024, timeout:180000 })
}
function rebuild(dir, target="backend") { return isolated(dir, "rebuild.mjs", [target]) }

const work = mkdtempSync(join(build,"self-"))
try {
  const files = join(work,"inputs")
  assemble(files)
  const hasRawFir = existsSync(join(files,"parser/dev/evilkt/kmr/fir/RawFir.kt"))
  if (hasRawFir) cpSync(join(import.meta.dirname,"dump-raw-fir.mjs"),join(files,"dump-raw-fir.mjs"))
  const sourceRoot = join(files,"source")
  const sources = list(sourceRoot).filter(file => file.endsWith(".kt"))
  const {compileKotlin} = await import(pathToFileURL(join(seed, "kjs-kmr.mjs")))
  const report = {
    source:manifest(sourceRoot),
    supportSource:manifest(join(files,"support")),
    parserSource:manifest(join(files,"parser")),
    syntaxApi:manifest(join(files,"syntax")),
    frontend:manifest(join(files,"kmr")),
    metadata:manifest(join(files,"headers")),
    stages:[],
  }
  let code = Buffer.from(buildModule(files,compileKotlin,"backend"))
  let support = Buffer.from(buildModule(files,compileKotlin,"support"))
  let parser = Buffer.from(buildModule(files,compileKotlin,"parser"))
  const stage = n => join(work,"stage"+n)
  for (let n=1; n<=3; n++) {
    const dir = stage(n)
    cpSync(files,dir,{recursive:true})
    writeFileSync(join(dir,"backend.mjs"),code)
    writeFileSync(join(dir,"support.mjs"),support)
    assert.ok(!parser.includes("./kmr/"), "Parser must not depend on the prebuilt KMR frontend")
    writeFileSync(join(dir,"parser.mjs"),parser)
    const summary = {stage:n, parserBytes:parser.length, parserSha256:digest(parser), bytes:code.length, sha256:digest(code),
      supportBytes:support.length, supportSha256:digest(support)}
    console.log("Stage",n,"backend",summary.bytes,summary.sha256,"support",summary.supportBytes,summary.supportSha256,
      "parser",summary.parserBytes,summary.parserSha256)
    report.stages.push(summary)
    if (n < 3) {
      support = rebuild(dir,"support")
      parser = rebuild(dir,"parser")
      code = rebuild(dir)
    }
  }
  assert.equal(report.stages[1].sha256,report.stages[2].sha256,"Stage 2 and 3 differ")
  assert.deepEqual(manifest(stage(2)),manifest(stage(3)), "The complete JS packages differ")
  assert.deepEqual(manifest(stage(1)),manifest(stage(2)), "Seed and JS compiler packages disagree")

  // A changed Kotlin emitter must change the next compiler's behavior.
  const changed = join(work,"changed")
  cpSync(stage(3),changed,{recursive:true})
  const numeric = join(changed,"source/dev/kjs/kmr/Numbers.kt")
  const original = readFileSync(numeric,"utf8")
  assert.equal(original.split("Math.imul(").length,2)
  writeFileSync(numeric,original.replace("Math.imul(","Math.imul(/* mutation */"))
  const mutated = rebuild(changed)
  assert.notEqual(digest(mutated),digest(code))
  writeFileSync(join(changed,"backend.mjs"),mutated)
  writeFileSync(numeric,original)
  assert.equal(digest(rebuild(changed)),digest(code),"Rebuilding the original input failed")
  for (const dir of [stage(3),changed]) {
    writeFileSync(join(dir,"Sample.kt"),"fun product(x:Int, y:Int) = x*y\nfun main() = println(product(6,7))")
    if (hasRawFir) {
      const fir = isolated(dir,"dump-raw-fir.mjs",["Sample.kt"]).toString()
      assert.match(fir,/FirNamedFunctionImpl.*product.*phase=RAW_FIR/)
    }
    const js = isolated(dir,"kjs-kmr-cli.mjs",["Sample.kt","--main"]).toString()
    assert.equal(js.includes("/* mutation */"),dir===changed)
    writeFileSync(join(dir,"sample.mjs"), js)
    assert.equal(isolated(dir,"sample.mjs").toString(),"42\n")
    rmSync(join(dir,"Sample.kt"))
    rmSync(join(dir,"sample.mjs"))
  }
  writeFileSync(join(changed,"backend.mjs"),code)
  // A reader rebuilt from a modified Kotlin source must actually be used
  // to load the compiler's KLIBs during the next compilation.
  const input = join(changed,"support/KlibArchive.kt")
  const originalReader = readFileSync(input,"utf8")
  const guard = 'require(manifest["builtins_platform"] == "JS") { "Expected a JS KLIB" }'
  assert.ok(originalReader.includes(guard))
  writeFileSync(input,originalReader.replace(guard,'require(manifest["builtins_platform"] != "JS") { "changed reader was invoked" }'))
  const changedReader = rebuild(changed,"support")
  assert.notEqual(digest(changedReader),digest(support))
  writeFileSync(join(changed,"support.mjs"),changedReader)
  assert.throws(() => rebuild(changed),e => e.stderr.toString().includes("changed reader was invoked"))
  // Verify that the JS frontend parses declarations from this generation.
  writeFileSync(input,originalReader)
  writeFileSync(join(changed,"support.mjs"),support)
  const headers = join(changed,"support/Library.kt")
  const originalHeaders = readFileSync(headers,"utf8")
  const header = 'appendLine("fun <T> Iterable<T>.drop(n: Int): List<T>")'
  assert.ok(originalHeaders.includes(header))
  writeFileSync(headers, originalHeaders.replace(header, 'appendLine("fun probeGeneration(): String")'))
  const changedHeaders = rebuild(changed,"support")
  assert.notEqual(digest(changedHeaders),digest(support))
  writeFileSync(join(changed,"support.mjs"),changedHeaders)
  // Other overloads (e.g. String.drop) can remain visible in the default imports.
  assert.throws(() => rebuild(changed,"support"),e =>
    /Library\.kt:\d+: \[(UNRESOLVED_REFERENCE|NONE_APPLICABLE)\].*\bdrop\b/.test(e.stderr.toString()))
  writeFileSync(headers,originalHeaders)
  writeFileSync(join(changed,"support.mjs"),support)
  const entry = join(changed,"parser/dev/evilkt/kmr/syntax/KotlinSyntax.kt")
  const originalEntry = readFileSync(entry,"utf8")
  const opening = "fun parseKotlin(text: CharSequence): ParsedKotlin {"
  assert.ok(originalEntry.includes(opening))
  writeFileSync(entry,originalEntry.replace(opening,opening+'\n    if (text.length > 0) error("modified Kotlin parser was called")'))
  const changedParser = rebuild(changed,"parser")
  assert.notEqual(digest(changedParser),digest(parser))
  writeFileSync(entry,originalEntry)
  writeFileSync(join(changed,"parser.mjs"),changedParser)
  assert.throws(() => rebuild(changed,"support"),e=>e.stderr.toString().includes("modified Kotlin parser was called"))
  report.mutation = {sha256:digest(mutated), checkedGeneratedCode:true, checkedReader:true, checkedHeaders:true,
    checkedParser:true}
  report.stable = true
  const packed = zip(Object.fromEntries(list(stage(3)).map(f=>[f,readFileSync(join(stage(3),f))])))
  const distribution = join(build,"distributions/kjs-kmr-js.zip")
  const replay = join(work,"replay")
  mkdirSync(replay)
  for (const [name, bytes] of Object.entries(unzipSync(packed))) {
    const file = join(replay,name)
    mkdirSync(resolve(file,".."), {recursive:true})
    writeFileSync(file,bytes)
  }
  assert.equal(digest(rebuild(replay)),digest(code),"Replaying the ZIP did not reproduce Stage 3")
  assert.equal(digest(rebuild(replay,"support")),digest(support),"Replaying the ZIP did not reproduce the reader")
  assert.equal(digest(rebuild(replay,"parser")),digest(parser),"Replaying the ZIP did not reproduce the parser")
  if (existsSync(target)) rmSync(target,{recursive:true})
  cpSync(stage(3),target,{recursive:true})
  writeFileSync(distribution,packed)
  report.archiveSha256 = digest(packed)
  writeFileSync(join(build,"bootstrap-js.json"),JSON.stringify(report,null,2)+"\n")
  console.log("Verified",sources.length,"KJS sources,",Object.keys(report.parserSource).length,
    hasRawFir ? "parser and Raw FIR files," : "parser files,", "KLIB reader and builtins.",distribution)
} finally {
  rmSync(work,{recursive:true,force:true})
}
