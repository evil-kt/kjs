import assert from "node:assert/strict"
import { join, delimiter } from "node:path"
import { execFileSync } from "node:child_process"
import { cases, compileBatch, declarations, json, save, load, work, read, group, tools, researchPlugin, study } from "./harness.mjs"
import { facts } from "./facts.mjs"
const input=await declarations()
const extra=facts(input)
input.snapshot[4].push(...extra)
input.compiler.dispose()
save("metadata.json",extra)
const mode=process.argv[2]??"5"
const {errors,successful}=await compileBatch(cases,"experiment",input.snapshot,{mode})
const observed=read(join(work,"experiment","audit.tsv")).trim().split("\n").map(r=>{
  const [fn,why,masked,inputs,level,proof,view,pos,key]=r.split("\t")
  return {fn,why,masked,inputs,level:Number(level),proof,view,pos:Number(pos),key}
})
const cases75=load("baseline").remaining
const all=json("calls")
const oracle=all.filter(x=>x.scope==="call")
// Read the checker witnesses only after the offline measurement has finished.
const hashes=execFileSync(tools.java,["-cp",[...tools.compiler,await researchPlugin()].join(delimiter),
  "dev.kjs.query.CompareKt",join(study,"calls.ir")],{encoding:"utf8"}).trim().split("\n").map((line,i)=>{
  const [idx,key]=line.split("\t")
  assert.equal(Number(idx),i)
  return key
})
assert.equal(hashes.length,all.length)
const survey=json("survey")
const rows=cases75.map(item=>{
  const name=item.name, phases=observed.filter(t=>t.fn==="vue."+name)
  assert.ok(phases.length,name)
  const final=phases.at(-1)
  const baseline=survey.find(x=>x.name===name),expected=oracle.find(x=>x.name===name)
  const recovered=!errors.has(name)
  const view=final.view
  if(recovered) {
    assert.ok(phases.every(x=>x.level),name)
    assert.ok(!baseline.errors.length,"previously rejected: "+name)
    assert.equal(view,expected.tsView,name+" differs from TS projection")
    assert.equal(final.key,hashes[all.indexOf(expected)],name+" differs in access, nullability or signature")
  }
  return {...item,phases,masked:final.masked,fixed:expected.fixed,diagnostics:baseline.errors,
    recovered,blocked:!recovered&&final.level===5,stage:recovered?Math.max(...phases.map(r=>r.level)):0}
})
save("observed.json",rows)
assert.equal(successful.length,61+rows.filter(r=>r.recovered).length)
for(const [name,grouped]of Object.entries(Object.groupBy(rows,r=>r.stage)))console.log(name,grouped.length,grouped.map(x=>x.name).join(" "))
console.log("Argument checks only",group(rows,r=>r.masked==="ok"?"OK":"unknown"))
await compileBatch(successful,"proof",input.snapshot,{mode,emit:true})
