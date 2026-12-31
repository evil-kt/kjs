// A successful backend bootstrap is necessary, but not sufficient for this gate.
// No kmr-frontend KLIB may be supplied to the compiler for these inputs.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { strFromU8, unzipSync } from "fflate"

const root = resolve(import.meta.dirname,"..")
const home = resolve(process.env.KMR_HOME || join(root,"../../../kmr"))
const archive = resolve(process.env.KMR_IR_SOURCES || join(home,"compiler/ir/build/distributions/kmr-ir-common.zip"))
const headers = join(root,"build/bootstrap-js/headers")
const output = join(root,"build/frontend-self")
const sha = data => createHash("sha256").update(data).digest("hex")
assert.equal(typeof WebAssembly,"undefined","Use --no-expose-wasm")
assert.ok(existsSync(headers),"Run npm run bootstrap:kmr first")
const {resolveModule, constant, read} = await import("../build/bootstrap-js/kmr/kjs-kmr-frontend.mjs")
const {readArchive} = await import("../build/bootstrap-js/support.mjs")
const {emitEsm} = await import("../build/bootstrap-js/backend.mjs")
const {parseKotlin} = await import("../build/bootstrap-js/parser.mjs")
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
// If the KMR measurement is present, use its module membership only. Every
// file and all of its text still come from the same source distribution.
const inventory = join(home,"compiler/ir/build/reports/self-compile/results.json")
if (existsSync(inventory)) {
  const {results} = JSON.parse(readFileSync(inventory,"utf8"))
  for (const name of ["raw-fir", "resolve"]) {
    const row = results.find(r=>r.kind==="frontend" && r.name===name)
    if (!row) continue
    const paths = row.paths.map(p=>{
      const start = Math.max(p.lastIndexOf("/org/")+1,p.lastIndexOf("/dev/evilkt/")+1)
      return "commonMain/" + p.slice(start || p.lastIndexOf("/")+1)
    })
    if (new Set(paths).size===paths.length && paths.every(p=>sources.includes(p))) units[name]=paths.sort()
  }
}
units.frontend = sources
const report = {input:sha(input), libraries:libs, results:[]}
mkdirSync(output, {recursive:true})
for (const [unit, files] of Object.entries(units)) {
  assert.ok(files.length)
  const paths = files.map(p=>p.slice("commonMain/".length))
  const texts = files.map(p=>strFromU8(zip[p]))
  const result = {unit, files:paths.length, phase:"frontend"}
  try {
    const sources = new Map(paths.map((path,i)=>[path,texts[i]]))
    const ir = resolveModule(sources,"kmr-"+unit,constant("LibraryPlatform","JS"),decoded)
    result.irFiles = read(ir,"files").length
    assert.equal(result.irFiles,files.length)
    result.phase = "backend"
    const js = emitEsm(ir,false)
    assert.ok(!js.includes("./kmr/kjs-kmr-frontend.mjs"),"Generated module references the seed frontend")
    result.phase = "emitted"
    if (unit === "syntax") {
      const current = readFileSync(join(root,"build/bootstrap-js/parser.mjs"))
      assert.equal(sha(js),sha(current),"The source parser did not rebuild itself")
      const sample = "fun answer() = 42"
      const {tree,errors} = parseKotlin(sample)
      assert.equal(errors.length,0)
      assert.equal(tree.getText(tree.getRoot()),sample)
      assert.ok(parseKotlin("fun broken( = 1").errors.length)
      result.phase = "self-compiled"
    }
    result.sha256 = sha(js)
    result.bytes = Buffer.byteLength(js)
    if (unit === "syntax") result.output = "../bootstrap-js/parser.mjs"
    else {
      result.output = unit + "-" + result.sha256 + ".mjs"
      writeFileSync(join(output,result.output),js)
      if (unit === "names") {
        const api = await import(pathToFileURL(join(output,result.output)))
        const names = api.Name.Companion
        assert.equal(names.identifier("foo").asString(),"foo")
        assert.equal(names.isValidIdentifier("a/b"),false)
        assert.equal(api.ClassId.Companion.fromString("dev/Outer.Inner",false).asString(),"dev/Outer.Inner")
        assert.equal(api.StandardClassIds.Int.asString(),"kotlin/Int")
        assert.equal(api.StandardClassIds.Map.asString(),"kotlin/collections/Map")
        result.phase = "executed"
      }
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
