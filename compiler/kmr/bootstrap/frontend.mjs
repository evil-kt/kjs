// A successful backend bootstrap is necessary, but not sufficient for this gate.
// No kmr-frontend KLIB may be supplied to the compiler for these inputs.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { strFromU8, unzipSync } from "fflate"

const root = resolve(import.meta.dirname,"..")
const home = resolve(process.env.KMR_HOME || join(root,"../../../kmr"))
const archive = resolve(process.env.KMR_IR_SOURCES || join(home,"compiler/ir/build/distributions/kmr-ir-common.zip"))
const full = process.argv.includes("--full")
const distribution = join(root,"build",full ? "full" : "bootstrap-js")
const headers = join(distribution,"headers")
const output = join(root,"build",full ? "frontend-full" : "frontend-self")
const sha = data => createHash("sha256").update(data).digest("hex")
assert.equal(typeof WebAssembly,"undefined","Use --no-expose-wasm")
assert.ok(existsSync(headers),"Run npm run "+(full ? "bootstrap:kmr-full" : "bootstrap:kmr")+" first")
const whole = full ? await import("../build/full/compiler.mjs") : null
const frontend = whole ?? await import("../build/bootstrap-js/kmr/kjs-kmr-frontend.mjs")
const readArchive = full ? bytes=>whole.Klib.Companion.read(bytes) :
  (await import("../build/bootstrap-js/support.mjs")).readArchive
const {emitEsm} = whole ?? await import("../build/bootstrap-js/backend.mjs")
const parserFiles = full ? [] :
  Object.keys(JSON.parse(readFileSync(join(root,"build/bootstrap-js.json"),"utf8")).parserSource)
const input = readFileSync(archive)
const zip = unzipSync(input)
const sources = Object.keys(zip).filter(p=>p.startsWith("commonMain/") && p.endsWith(".kt")).sort()
assert.ok(sources.length > 0)
const libs = readdirSync(headers).filter(f=>f.endsWith(".klib") && f !== "kmr-frontend.klib").sort()
const metadata = libs.map(f=>readFileSync(join(headers, f)))
for (const bytes of metadata) {
  const entries = unzipSync(bytes)
  assert.ok(entries["default/manifest"])
  assert.ok(Object.keys(entries).every(f=>f.endsWith("/") || f.endsWith(".knm") || f === "default/manifest"))
  assert.ok(!Object.keys(entries).some(f=>f.includes("package_dev.evilkt.kmr")), "KMR metadata on the classpath")
}
const decoded = metadata.map(bytes=>readArchive(new Int8Array(bytes)))
const units = {
  names: sources.filter(p=>p.startsWith("commonMain/org/jetbrains/kotlin/name/")),
  syntax: sources.filter(p=>p.includes("/dev/evilkt/kmr/syntax/") || p.includes("/org/jetbrains/kotlin/kmp/") || p.endsWith("FlexLexer.kt")),
}
// Use the published module archives as the file manifests. A mismatched
// checkout or stale generated file must not silently alter a closure.
for (const [name, file] of [
  ["raw-fir",process.env.KMR_RAW_FIR_SOURCES || join(home,"compiler/raw-fir/build/distributions/kmr-raw-fir-common.zip")],
  ["resolve",process.env.KMR_RESOLVE_SOURCES || join(home,"compiler/ir/build/distributions/kmr-resolve-common.zip")],
]) {
  if (name==="raw-fir" && parserFiles.includes("dev/evilkt/kmr/fir/RawFir.kt")) {
    units[name] = parserFiles.map(f=>"commonMain/"+f).sort()
    for (const f of units[name]) assert.equal(sha(zip[f]),sha(readFileSync(join(distribution,"parser",f.slice(11)))),f)
    continue
  }
  if (!existsSync(file) || process.env.KMR_IR_SOURCES && !process.env[name==="raw-fir"?"KMR_RAW_FIR_SOURCES":"KMR_RESOLVE_SOURCES"]) continue
  const entries = unzipSync(readFileSync(file))
  units[name] = Object.keys(entries).filter(f=>f.startsWith("commonMain/") && f.endsWith(".kt")).sort()
  for (const f of units[name]) assert.equal(sha(entries[f]),sha(zip[f]),"Mismatched source archive at "+f)
}
units.frontend = sources
const report = {input:sha(input), compiler:full ? sha(readFileSync(join(distribution,"compiler.mjs"))) :
  sha(readFileSync(join(distribution,"backend.mjs"))), libraries:libs, results:[]}
mkdirSync(output, {recursive:true})
cpSync(join(distribution,"syntax"),join(output,"syntax"),{recursive:true})
for (const [unit, files] of Object.entries(units)) {
  assert.ok(files.length)
  const paths = files.map(p=>p.slice("commonMain/".length))
  const texts = files.map(p=>strFromU8(zip[p]))
  const result = {unit, files:paths.length, phase:"frontend"}
  try {
    const sources = new Map(paths.map((path,i)=>[path,texts[i]]))
    const module = unit==="raw-fir" ? "kmr-syntax" : "kmr-"+unit
    const ir = full ? whole["dev.evilkt.kmr.ir.compileToIr#1"](sources,module,whole.LibraryPlatform.JS,decoded) :
      frontend.resolveModule(sources,module,frontend.constant("LibraryPlatform","JS"),decoded)
    result.irFiles = full ? ir.files.length : frontend.read(ir,"files").length
    assert.equal(result.irFiles,files.length)
    result.phase = "backend"
    const js = emitEsm(ir,false)
    assert.ok(!js.includes("./kmr/kjs-kmr-frontend.mjs"),"Generated module references the seed frontend")
    result.phase = "emitted"
    result.sha256 = sha(js)
    result.bytes = Buffer.byteLength(js)
    const bundled = !full && unit === (parserFiles.includes("dev/evilkt/kmr/fir/RawFir.kt") ? "raw-fir" : "syntax")
    if (bundled) {
      assert.equal(result.sha256,sha(readFileSync(join(distribution,"parser.mjs"))),"Parser did not reproduce itself")
      result.output = "../bootstrap-js/parser.mjs"
    } else {
      result.output = unit + "-" + result.sha256 + ".mjs"
      writeFileSync(join(output,result.output),js)
    }
    {
      const api = await import(pathToFileURL(join(output,result.output)))
      if (unit === "names") {
        const names = api.Name.Companion
        assert.equal(names.identifier("foo").asString(),"foo")
        assert.equal(names.isValidIdentifier("a/b"),false)
        assert.equal(api.ClassId.Companion.fromString("dev/Outer.Inner",false).asString(),"dev/Outer.Inner")
        assert.equal(api.StandardClassIds.Int.asString(),"kotlin/Int")
        assert.equal(api.StandardClassIds.Map.asString(),"kotlin/collections/Map")
      } else {
        const sample = "fun answer() = 42"
        const {tree,errors} = api.parseKotlin(sample)
        assert.equal(errors.length,0)
        assert.equal(tree.getText(tree.getRoot()),sample)
        assert.ok(api.parseKotlin("fun broken( = 1").errors.length)
        if (unit === "raw-fir") {
          const raw = new api.RawFirBuilder().build("Sample.kt",sample)
          assert.match(api.dumpRawFir(raw),/FirNamedFunctionImpl.*answer.*phase=RAW_FIR/)
        }
      }
      if (unit === "resolve" || unit === "frontend") {
        const map = new Map([["Sample.kt","fun answer() = 42"]])
        const name = unit === "resolve" ? "dev.evilkt.kmr.resolve.resolveFir#1" : "dev.evilkt.kmr.ir.compileToIr#1"
        const graph = api[name](map,"sample",api.LibraryPlatform.JS,[])
        assert.equal(graph.files.length,1)
        if (unit === "frontend") assert.match(api.dumpOrFail(graph),/FUN name:answer .*returnType:kotlin.Int/)
      }
      result.phase = bundled ? "self-compiled" : "executed"
    }
  } catch (error) {
    result.error = String(error.message || error)
    const m = /^(.*\.kt):(\d+): (.*)/.exec(result.error)
    if (m && paths.includes(m[1])) {
      const lines = texts[paths.indexOf(m[1])].slice(0, Number(m[2])).split("\n")
      result.position = [m[1], lines.length, lines.at(-1).length+1].join(":")
    }
    process.exitCode = 1
  }
  console.log(unit, result.files, result.phase, result.position ?? "", result.error ?? result.sha256)
  report.results.push(result)
  writeFileSync(join(output,"results.json"), JSON.stringify(report,null,2)+"\n")
}
