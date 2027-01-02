// Runs only the shipping CLI plugin and the shipping worker. The original
// experiment's HTML supplies the frozen set of names, never return types.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join,resolve } from "node:path"
import { createHash } from "node:crypto"
import { compareMigration } from "./migration.mjs"

const cwd=resolve(import.meta.dirname,"../..")
const dir=join(cwd,".kjs/vue-study")
const read=file=>readFileSync(file,"utf8")
const load=name=>JSON.parse(read(join(dir,name+".json")))
const original=JSON.parse(read(join(import.meta.dirname,"fallback/index.html")).match(/const study=(.+)\r?\n/)[1])
const survey=load("survey")
assert.equal(createHash("sha256").update(read(join(dir,"survey.kt"))).digest("hex"),original.sourceHash)
assert.equal(survey.length,136)
const offline=new Set(load("detached").map(t=>t.name))
assert.equal(offline.size,load("strictPass").length)
const comparison=compareMigration(load("catalog"),survey,load("calls"),load("detached"))
assert.deepEqual(offline,new Set(load("strictPass").map(t=>t.name)))
// Keep the frozen baseline. Only these exact upgrades are expected when the
// compiler recognizes native promises instead of projecting three methods.
const promiseChanges = []
for (const name of ["defineComponent","defineAsyncComponent"]) {
  const before = originalView(name)
  promiseChanges.push({name,field:"tsView",before,after:before.replace(
    "serverPrefetch:var?function<nullable<deferred>>","serverPrefetch:var?function<nullable<promise<dynamic>>>")})
}
function originalView(name) {
  const value = comparison.changes.find(c=>c.name===name && c.field==="tsView")?.before
  assert.ok(value?.includes("serverPrefetch:var?function<nullable<deferred>>"),name)
  return value
}
const methods = "{catch:method/-1,finally:method/-1,then:method/-1}"
for (const [field,before,after] of [["routes",["prepared"],["local"]],["results",["shape"],["promise"]],
  ["actual","prepared","local"],["view",methods,"promise<void>"],["tsView",methods,"promise<void>"]])
  promiseChanges.push({name:"nextTick",field,before,after})
assert.deepEqual(comparison.changes,promiseChanges)
console.log(survey.length+" calls compared to "+comparison.version+" with typed nextTick and serverPrefetch. No new fallback.")
for(const r of original.rows){
  const current=survey.find(x=>x.name===r.name)
  assert.ok(current,r.name)
  if(r.stage>0)assert.ok(offline.has(r.name),"Lost experimental proof for "+r.name)
  if(r.kind==="blocked")assert.ok(offline.has(r.name)||current.routes.includes("projection"),r.name)
}
for(const name of ["ref","reactive","watch","computed","useModel","defineModel","withDefaults",
  "effect","stop","createRenderer","useCssModule","useSlots","defineSlots","createSlots","defineEmits",
  "useSSRContext","hydrateOnIdle","hydrateOnVisible","hydrateOnMediaQuery","hydrateOnInteraction","withScopeId"]){
  assert.ok(offline.has(name),name)
}
for(const name of ["defineComponent","defineAsyncComponent"])assert.ok(load("accepted").some(t=>t.name===name))
for(const [name,...args]of [["oracle"],["check","--live"],["late"],["runtime"]]){
  execFileSync(process.execPath,[join(import.meta.dirname,"fallback",name+".mjs"),"--production",...args],{cwd,stdio:"inherit"})
}
console.log("Production results include all 42 previously isolated cases. No benchmark plugin used.")
