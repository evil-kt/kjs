import assert from "node:assert/strict"
import { cases, compileBatch, declarations, json, save, load } from "./harness.mjs"
import { facts } from "./facts.mjs"
const input=await declarations()
input.snapshot[4].push(...facts(input))
input.compiler.dispose()
const rows=load("observed")
const base=load("baseline")
const stages=[]
for (const step of [1,2,3,4]) {
  const {successful}=await compileBatch(cases,"level"+step,input.snapshot,{mode:String(step)})
  const expected=[...base.accepted,...rows.filter(r=>r.recovered&&r.stage<=step).map(x=>x.name)]
  assert.deepEqual(successful.map(x=>x.name).sort(),expected.sort())
  stages.push({step,ok:successful.length})
}
save("stages.json",stages)
if (process.argv.includes("--live")) {
  const summary=[]
  for(const step of [4,5]){
    const {events,errors,successful}=await compileBatch(cases,"live"+step,input.snapshot,{mode:String(step),live:true})
    const initial=json("survey")
    assert.deepEqual([...errors.keys()].sort(),initial.filter(s=>s.errors.length).map(s=>s.name).sort())
    const requests=events.filter(([phase,route,,,,,why])=>phase==="resolve"&&
      (route==="typescript"||route==="dynamic"&&why))
    const queried=requests.filter(e=>e[2].startsWith("vue.")).map(e=>e[2].slice(4))
    const expected=rows.filter(t=>!t.recovered&&(!t.blocked||step<5))
    assert.deepEqual(queried.sort(),expected.flatMap(x=>Array(x.requests).fill(x.name)).sort())
    for(const r of rows.filter(t=>t.blocked)){
      const current=errors.get(r.name)
      assert.ok(current.every(m=>/^cannot project /i.test(m)),r.name)
    }
    const calls={step,ok:successful.length,queried,other:requests.filter(e=>!e[2].startsWith("vue.")).map(e=>e[2])}
    console.log("Live",step,"different Vue APIs",new Set(queried).size,"Vue requests",queried.length,"other",calls.other)
    summary.push(calls)
  }
  save("live.json",summary)
}
