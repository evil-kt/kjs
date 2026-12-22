// Keep additional TS projections out of the "offline success" denominator.
// These probes test why hiding one unrepresentable part is sometimes useful,
// and when erasing the wrapper produces an actual false type error.
import assert from "node:assert/strict"
import ts from "typescript"
import { join } from "node:path"
import { api, work, read, save, declarations, json } from "./harness.mjs"

const probes=[
  ["useModel", "call_useModel.value", "string"],
  ["defineModel", "call_defineModel.value", "unknown"],
  ["guardReactiveProps", "call_guardReactiveProps?.ref_for", "boolean | undefined"],
  ["guardReactiveProps", "call_guardReactiveProps?.ref_key", "string | undefined"],
  ["useAttrs", "call_useAttrs.class"],
  ["useAttrs", "call_useAttrs.style"],
  ["useCssModule", 'call_useCssModule["headline"]',"string"],
  ["useSlots", 'call_useSlots["default"]'],
  ["defineSlots", 'call_defineSlots["default"]'],
  ["mergeProps", 'call_mergeProps["name"]', "unknown"],
  ["toHandlers", 'call_toHandlers["onClick"]'],
  ["createSlots", 'call_createSlots["header"]'],
  ["normalizeProps", 'call_normalizeProps?.["name"]'],
  ["useSSRContext", 'call_useSSRContext?.["active"]'],
  ["createRenderer", "call_createRenderer.render"],
  ["createRenderer", "call_createRenderer.createApp"],
  ["withDefaults", "call_withDefaults.active", "boolean"],
  ["effect", "call_effect()", "string"],
  ["effect", "call_effect.effect"],
  ["stop", "V.stop(call_effect)", "void"],
  ["stop", 'V.stop(() => "hello")', "TS2345"],
  ["useModel", "call_useModel.value = 1", "TS2322"],
  ["withDefaults", "call_withDefaults.active = false", "TS2540"],
  ["createRenderer", "call_createRenderer.render(null, sample_element())", "void"],
  ["createRenderer", "call_createRenderer.render(null, false)", "TS2345"]
]
const path=join(work,"boundaries.ts")
const text=read(join(work,"oracle.ts")).split("const call_bad0 =")[0]+
  probes.map(([,expr],i)=>"const part_"+i+" = "+expr).join("\n")
save("boundaries.ts",text)
const program=ts.createProgram([path],{...api.context.options,noEmit:true,skipLibCheck:false})
const source=program.getSourceFile(path), checker=program.getTypeChecker()
const errors=[...program.getSyntacticDiagnostics(source),...program.getSemanticDiagnostics(source)]
const statements=source.statements.filter(ts.isVariableStatement).flatMap(v=>v.declarationList.declarations)
const input=await declarations()
const results=probes.map(([api,expression,want],i)=>{
  const d=statements.find(n=>n.name.text==="part_"+i)
  const err=errors.find(e=>d.getStart()<=e.start && e.start<d.end)
  const t=checker.getTypeAtLocation(d.initializer)
  const type=err?"TS"+err.code:checker.typeToString(t,source)
  if(want)assert.equal(type,want,expression+" returned "+type)
  let projected=""
  if(!err)try{
    const temporary=new Map()
    const result=input.project(checker,t,temporary,expression,{lazy:true})
    projected=input.projected(result,temporary)[0]
  }catch(e){
    if(!/Cannot project|Excessively deep/.test(e.message))throw e
    projected="blocked"
  }
  return {api,expression,type,projected}
})
input.compiler.dispose()
assert.equal(errors.length,results.filter(r=>r.type.startsWith("TS")).length)
const stop=json("calls").find(t=>t.scope==="chain"&&t.name==="stop")
assert.match(stop.diagnosis,/TS2345.*effect/)
save("boundaries.json",results)
for(const r of results)console.log(r.expression,"=>",r.type,r.projected)
