// All additional argument sets and chains from the previous survey, only for
// the 75 names. This emitter deliberately reuses the original Kotlin preamble.
import assert from "node:assert/strict"
import { join } from "node:path"
import { compileBatch, declarations, group, load, json, read, save, work } from "./harness.mjs"
import { facts } from "./facts.mjs"

const ns="dev.kjs.npm.vue."
function emit([kind,value,...parts]){
  switch(kind){
    case "undefined":case "null":return kind
    case "text":return JSON.stringify(value)
    case "string":return "textArg"
    case "number":return "numArg"
    case "bool":return value
    case "record":return "obj("+parts.map(([,k,t])=>JSON.stringify(k)+" to "+emit(t)).join(", ")+")"
    case "list":return "arrayOf("+parts.map(emit).join(", ")+")"
    case "fixture":return "dev.kjs.tables.sample_"+value+"()"
    case "from":return ns+value+"("+parts.map(emit).join(", ")+")"
    case "function":{
      if(parts.length===1){
        if(parts[0][0]==="void")return "callback0"
        if(parts[0][0]==="string")return "callback1"
        if(parts[0][0]==="function")return "returnsStringFn"
      }
      if(parts.length===2 && parts[1][0]==="string"){
        if(parts[0][0]==="number")return "numberToString"
        if(parts[0][0]==="string")return "callback6"
      }
    }
  }
  throw Error("unrecognized "+kind)
}
const extra="private val returnsStringFn = { callback1 }\nprivate val numberToString = { _: Double -> textArg }\n"
// Include the helper in the dependency scan, also if no probe refers directly
// to callback1 in a subset run.
const names=new Set(load("baseline").remaining.map(v=>v.name))
const rows=json("calls").filter(t=>t.scope!=="call"&&names.has(t.name)).map((t,i)=>({
  name:"extra"+i,api:t.name,scope:t.scope,invocation:ns+t.name+"("+t.args.map(emit).join(", ")+")",
  expected:t.tsView,oracle:t.oracle,diagnostic:t.diagnosis
}))
const input=await declarations()
const base=await compileBatch(rows,"variantStock",input.snapshot,{extra})
input.snapshot[4].push(...facts(input))
input.compiler.dispose()
const result=await compileBatch(rows,"variantExperiment",input.snapshot,{extra,mode:"5"})
const logs=read(join(work,"variantExperiment/audit.tsv")).split("\n").map(l=>l.split("\t"))
const summary=rows.map(r=>{
  const before=!base.errors.has(r.name),after=!result.errors.has(r.name)
  const reasons=result.errors.get(r.name)??[]
  const status=before?"existing":after?"recovered":reasons.every(m=>/^cannot project/i.test(m))?"blocked":"needsTS"
  if(before)assert.ok(after,r.name)
  if(after){
    assert.ok(r.oracle==="local"||r.oracle==="dynamic",r.api)
    if(!before)assert.ok(logs.some(([fn,,,,,,view])=>fn==="vue."+r.api&&view===r.expected),r.api)
  }
  return {name:r.api,invocation:r.invocation,scope:r.scope,status,oracle:r.oracle,issues:reasons}
})
save("variants.json",summary)
console.log("Alternate input sets",group(summary,t=>t.status))
await compileBatch(result.successful,"variantProof",input.snapshot,{mode:"5",extra,emit:true})
