import assert from "node:assert/strict"
import { cases, compileBatch, declarations, json, save, hash, read, study } from "./harness.mjs"
const {compiler,plan,snapshot}=await declarations()
save("plan.json",plan)
compiler.dispose()
const survey=json("survey")
const remote=survey.filter(s=>s.reasons.length)
assert.equal(remote.length,75)
assert.equal(cases.length,136)
const {errors,successful}=await compileBatch(cases,"stock",snapshot)
assert.deepEqual([...errors.keys()].sort(),remote.map(s=>s.name).sort())
const tsv=read(study+"/survey.tsv").trim().split("\n").map(x=>x.split("\t"))
const requests=tsv.filter(([stage,route,name,,,,why])=>stage==="resolve"&&name.startsWith("vue.")&&
  (route==="typescript" || route==="dynamic"&&why))
assert.equal(requests.length,80)
const remaining=remote.map(s=>({name:s.name,reason:s.reasons[0],requests:requests.filter(t=>t[2]==="vue."+s.name).length}))
assert.ok(remaining.every(r=>r.requests>0))
save("baseline.json",{kotlin:hash(read(study+"/survey.kt")),accepted:successful.map(x=>x.name),remaining})
console.log("Stock failure set exactly matches the 75 remote names in the original online trace.")
