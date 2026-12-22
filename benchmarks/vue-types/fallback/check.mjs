import assert from "node:assert/strict"
import { cases, compileBatch, declarations, load, save, group, work, read, production } from "./harness.mjs"
import { join } from "node:path"
import { facts } from "./facts.mjs"
import { invalid,typed } from "./controls.mjs"

const input=await declarations()
if(!production)input.snapshot[4].push(...facts(input))
input.compiler.dispose()
const rows=production?[]:load("observed").filter(t=>t.recovered||t.blocked)
const checks=load("oracle")
const mode=production?"stock":"5"
for(const item of rows)assert.ok(invalid.some(c=>c.api===item.name),"Missing control for "+item.name)
for(const item of invalid)assert.ok(checks.find(t=>t.name===item.name).errors.length,item.name)
const {errors,successful}=await compileBatch(invalid,"bad",input.snapshot,{mode})
const outcomes=invalid.map(t=>{
  const messages=errors.get(t.name)??[]
  const checker=messages.some(s=>s.includes("service unavailable"))
  const local=messages.some(s=>/^TS\d+/.test(s))
  assert.ok(messages.every(m=>!/cannot project/i.test(m)),t.api+" masked a bad argument")
  return {...t,messages,decision:!messages.length?"escaped":local?"local":checker?"fallback":"Kotlin"}
})
console.log("Negative outcomes",group(outcomes,t=>t.decision))
save("controls.json",outcomes)
assert.deepEqual(successful,[],"TS rejected these calls; the offline experiment must not accept them")
const use=typed.map(({api,decl})=>({name:"typed_"+api,
  invocation:decl.replace("@",cases.find(c=>c.name===api).invocation)}))
const reads=await compileBatch(use,"reads",input.snapshot,{mode,emit:true})
assert.equal(reads.successful.length,use.length)
const wrong=use.map(x=>({name:x.name,invocation:x.invocation.replace(/^val x: [^=]+ =/,"val x: List<String> =")}))
const rejects=await compileBatch(wrong,"typesRejected",input.snapshot,{mode})
for(const x of wrong){
  const issues=rejects.errors.get(x.name)
  assert.ok(issues?.some(m=>/type mismatch/i.test(m)),x.name+JSON.stringify(issues))
  assert.ok(!issues.some(m=>m.includes("service unavailable")),x.name)
}
const trace=read(join(work,"typesRejected/trace.tsv"))
assert.ok(!trace.includes("\tfailure\t"))
console.log("Read checks and incompatible assignments:",use.length,"each")
if (process.argv.includes("--live")) {
  const connected=await compileBatch(invalid,"connected",input.snapshot,{mode,live:true})
  assert.deepEqual(connected.successful,[])
  const diagnostics=outcomes.map(t=>{
    const errors=connected.errors.get(t.name)
    const ts=errors.find(m=>/^TS\d+/.test(m))
    if(t.decision==="fallback") assert.ok(ts,JSON.stringify({t,errors}))
    return {api:t.api,expr:t.expr,decision:t.decision,ts:ts?.split(" ")[0]??"Kotlin"}
  })
  save("connectedControls.json",diagnostics)
  console.log("Live negative decisions",group(diagnostics,t=>t.ts))
}
