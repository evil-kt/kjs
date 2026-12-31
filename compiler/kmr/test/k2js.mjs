// Reuse the upstream KMR K2/JS reference runs. Check both the original
// inputs and the exact reference bytes before counting a match.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { dumpIr } from "../build/full/kjs-kmr.mjs"

const root = resolve(import.meta.dirname,"..")
const home = resolve(process.env.KMR_HOME || join(root,"../../../kmr"))
const reports = join(home,"compiler/ir/build/reports")
const suites = process.argv.length>2 ? process.argv.slice(2) : ["js-parity","cross-klib","kvue-runtime","kvui"]
const sha = bytes=>createHash("sha256").update(bytes).digest("hex")
function checked(entries) {
  return Object.entries(entries).map(([file,hash])=>{
    const bytes = readFileSync(file)
    assert.equal(sha(bytes),hash,"Stale K2/JS input "+file)
    return bytes
  })
}
assert.equal(typeof WebAssembly,"undefined","Run with --no-expose-wasm")
const results = []
for (const suite of suites) {
  assert.ok(["js-parity","cross-klib","kvue-runtime","kvui"].includes(suite))
  const dir=join(reports,suite)
  const manifest=join(dir,"results.json")
  const result={suite}
  try {
    assert.ok(existsSync(manifest),"Missing KMR reference report "+manifest)
    const meta=JSON.parse(readFileSync(manifest))
    assert.equal(meta.platform,"JS")
    const ref=readFileSync(join(dir,"k2.ir"))
    assert.equal(sha(ref),meta.stages.ir.sha256,"Stale K2/JS result for "+suite)
    const module=/^MODULE_FRAGMENT name:<([^>]+)>/.exec(ref.toString("utf8",0,256))[1]
    const paths=Object.keys(meta.sources)
    const sources=checked(meta.sources).map(bytes=>bytes.toString("utf8"))
    const libraries=checked(meta.klibs).map(bytes=>bytes.toString("base64"))
    const ir=Buffer.from(dumpIr(module,paths,sources,libraries))
    Object.assign(result,{compiler:meta.compiler,files:paths.length,libraries:libraries.length,
      bytes:ir.length,expected:sha(ref),actual:sha(ir)})
    if (!ir.equals(ref)) {
      const output=join(root,"build",suite+"-full.ir")
      writeFileSync(output,ir)
      throw Error("Different IR, compare "+output+" with "+join(dir,"k2.ir"))
    }
    console.log(suite,paths.length,ir.length,result.actual)
  } catch (error) {
    result.error=String(error.message??error)
    console.error(suite,result.error)
    process.exitCode=1
  }
  results.push(result)
}
writeFileSync(join(root,"build/full-k2js.json"),JSON.stringify(results,null,2)+"\n")
