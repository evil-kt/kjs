// Run from the kjs root after npm run build:cli.
import { execFileSync } from "node:child_process"
import { join, resolve } from "node:path"
import { appendFileSync, existsSync, cpSync, mkdtempSync, mkdirSync, readFileSync, symlinkSync } from "node:fs"
import { extract } from "tar"
import assert from "node:assert/strict"

const cwd=resolve(import.meta.dirname,"../../..")
const env={...process.env}
const pinned="0.14.0-generics.1"
if(JSON.parse(readFileSync(join(cwd,"package.json"))).version!==pinned){
  // The audit measured the previous release. Replaying its intervention on
  // the new evaluator would measure the same rules twice and destroy history.
  mkdirSync(join(cwd,".kjs"),{recursive:true})
  const temp=mkdtempSync(join(cwd,".kjs/vue-baseline-"))
  await extract({cwd:temp,file:join(cwd,"release","kjs-"+pinned+".tgz"),strip:1})
  symlinkSync(join(cwd,"node_modules"),join(temp,"node_modules"),"dir")
  for(const path of ["benchmarks/vue-types","examples/type-system/src","examples/type-system/kotlin.json",
      "examples/type-system/package.json"])cpSync(join(cwd,path),join(temp,path),{recursive:true})
  // Only the copied benchmark sources need the old compiler's type name.
  appendFileSync(join(temp,"benchmarks/vue-types/Probe.kt"),"\ninternal typealias TsType = Ts\n")
  execFileSync(process.execPath,["benchmarks/vue-types/fallback/run.mjs","--refresh",...process.argv.slice(2)],
    {cwd:temp,env,stdio:"inherit"})
  console.log("Isolated historical reproduction:",temp)
  process.exit(0)
}
for(const k of ["KJS_INFERENCE_MODE","KJS_INFERENCE_TRACE","KJS_PROJECTION_BACKEND","KJS_MATERIALIZED"])delete env[k]
function run(name,...args){
  console.log("[vue audit]",name)
  execFileSync(process.execPath,[join(import.meta.dirname,name),...args],{cwd,stdio:"inherit",env})
}
assert.ok(existsSync(join(cwd,"lib/kotlin.js")),"Run npm run build:cli first")
const source=join(cwd,".kjs/vue-study")
if(process.argv.includes("--refresh") ||
    ["survey.kt","survey.tsv","survey.json","catalog.json","calls.json","calls.ir"].some(f=>!existsSync(join(source,f)))){
  run("../run.mjs")
  run("../fir.mjs")
}
run("baseline.mjs")
run("oracle.mjs")
run("measure.mjs")
run("layers.mjs","--live")
run("check.mjs","--live")
run("variants.mjs")
run("late.mjs")
run("boundaries.mjs")
run("runtime.mjs")
run("cost.mjs")
if(!process.argv.includes("--measure-only"))run("report.mjs")
