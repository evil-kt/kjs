// This is a benchmark harness. The installed compiler and the source tree
// stay untouched. The offline JVM only receives a declaration snapshot.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, copyFileSync } from "node:fs"
import { resolve, join, relative } from "node:path"
import { pathToFileURL } from "node:url"
import { calls } from "../calls.mjs"
import { projectAt } from "../../../tool/project.mjs"
import { generate } from "../../../tool/api.mjs"
import { typeContext } from "../../../tool/typescript.mjs"
import { node, version, encodeTree } from "../../../tool/type-ir.mjs"
import { compileKotlin, compilePlugin } from "../../../lib/kotlin.js"
import { pluginDir } from "../../../tool/compiler.mjs"
import { provision } from "../../../lib/toolchain.js"

export const repo=resolve(import.meta.dirname,"../../..")
export const production=process.argv.includes("--production")
export const study=join(repo,".kjs/vue-study"), work=join(repo,production?".kjs/vue-official":".kjs/vue-75")
export const read=path=>{
  const text=readFileSync(path,"utf8")
  return path.endsWith(".kt") ? text.replace(/\r\n?/g,"\n") : text
}
export const json=name=>JSON.parse(read(join(study,name+".json")))
export const save=(name,data)=>writeFileSync(join(work,name),typeof data==="string"?data:JSON.stringify(data,null,2)+"\n")
export const source=name=>join(import.meta.dirname,name)
export const hash=data=>createHash("sha256").update(data).digest("hex")
export const load=name=>JSON.parse(read(join(work,name+".json")))
export const group=(rows,key)=>Object.fromEntries(Object.entries(Object.groupBy(rows,key)).map(([k,v])=>[k,v.length]))
export function replaceOne(src,find,replacement) {
  const result=src.split(find)
  assert.equal(result.length,2,"benchmark adapter out of sync: "+find)
  return result.join(replacement)
}
mkdirSync(work,{recursive:true})
const project = projectAt(join(repo,"examples/type-system"))
const npm={vue:{package:"vue"}}
const contract=read(join(project.src,"Types.kt")).split('"""')[1]
const fixtures=new Map()
function collect([kind,name,...children]){
  if(kind==="fixture") fixtures.set(name,children[0][1])
  children.forEach(collect)
}
for(const c of calls) if(c.scope==="call") c.args.forEach(collect)
const inputs=join(work,"inputs.ts")
writeFileSync(inputs,'import type * as V from "vue"\n'+[...fixtures].map(([k,t])=>"export declare function sample_"+k+"(): "+t).join("\n"))
const context={...typeContext(project),root:repo,npm,contracts:[contract]}
export const api=generate(inputs,npm,{context,vite:true})
// The archived 0.14 package predates the shared annotations KLIB.
const bindings=[api.kotlin,api.npm.get("vue")]
if(!production){
  assert.equal(JSON.parse(read(join(repo,"package.json"))).version,"0.14.0-generics.1","Use fallback/run.mjs to replay the archived package")
  bindings.push(read(join(repo,"tool/JsSignature.kt")))
}
const generated=bindings.map((content,i)=>{
  const path=join(work,"Generated"+i+".kt")
  writeFileSync(path,content)
  return path
})
export const tools=await provision(project.tools)
const old=read(join(study,"survey.kt"))
export const prefix=old.slice(0,old.indexOf("fun probe_"))
export const cases=json("survey").map(({name,invocation})=>({name,invocation}))
for(const {name,invocation} of cases) assert.ok(old.includes("fun probe_"+name+"() { "+invocation+" }"),name)

// The prepass can inspect the exported TS declarations but never sees a
// Kotlin file or argument values. Instrument private helpers in a scratch
// copy, with explicit checks that their source still matches this experiment.
export async function declarations(){
  if(production){
    const {createInference}=await import("../../../tool/infer.mjs")
    const compiler=createInference(api.header,api.base,context)
    const plan=compiler.plan()
    const snapshot=node("snapshot",version,node("environment",context.environment??"main"),
      node("fallback","typescript",node("exactOptional",!!context.options.exactOptionalPropertyTypes)),
      plan,node("contract",contract,compiler.contractPlan(contract)))
    return {compiler,plan,snapshot}
  }
  for(const m of ["type-ir.mjs","type-wire.mjs"])copyFileSync(join(repo,"tool",m),join(work,m))
  const src=read(join(repo,"tool/infer.mjs"))
  const audit=replaceOne(src,"return { infer, rows, plan, contractPlan, expand, dispose:",
    "return { audit: () => ({program:service.getProgram(),api,project,projected}), infer, rows, plan, contractPlan, expand, dispose:")
  save("infer.mjs",audit)
  const {createInference}=await import(pathToFileURL(join(work,"infer.mjs")))
  const compiler=createInference(api.header,api.base,context)
  const plan=compiler.plan()
  const extra=compiler.audit()
  const snapshot=node("snapshot",version,node("environment",context.environment??"main"),
    node("fallback","typescript",node("exactOptional",!!context.options.exactOptionalPropertyTypes)),
    plan,node("contract",contract,compiler.contractPlan(contract)))
  return {compiler,plan,snapshot,...extra}
}

// For connected controls the same TS Program that prepared the additional
// closed returns must own the late member table. Never hand it an answer
// computed from an invocation or carry a Program across the worker boundary.
async function liveWorker(){
  if(production){
    const {startInference}=await import("../../../tool/service.mjs")
    return startInference(api.header,api.base,context)
  }
  const factsModule=JSON.stringify(pathToFileURL(source("facts.mjs")).href)
  let src='import { facts } from '+factsModule+'\n'+read(join(repo,"tool/service.mjs"))
  src=replaceOne(src,'  const snapshot = node("snapshot"',[
    '  const plan = compiler.plan()',
    '  const declarationInput = {compiler,plan,...compiler.audit()}',
    '  const snapshot = node("snapshot"'
  ].join("\n"))
  src=replaceOne(src,'    compiler.plan(), ...contracts.map','    plan, ...contracts.map')
  src=replaceOne(src,'  const payload = encodeTree(snapshot)',
    '  plan.push(...facts(declarationInput))\n  const payload = encodeTree(snapshot)')
  save("service.mjs",src)
  const { startInference }=await import(pathToFileURL(join(work,"service.mjs")))
  return startInference(api.header,undefined,api.base,context)
}

export async function researchPlugin(){
  const fir=join(repo,"compiler/fir")
  const path=join(work,"Inference.kt")
  let body=read(join(fir,"Inference.kt"))
  body=replaceOne(body,"val outcome = when {\n                    compare ->", "val original = when {\n                    compare ->")
  body=replaceOne(body,"route = when {\n                    outcome is Outcome.Resolved",
    "val outcome = Audit.observe(snapshot,projection,query,original)\n                route = when {\n                    outcome is Outcome.Resolved")
  writeFileSync(path,body)
  const sources=readdirSync(fir).filter(f=>f.endsWith(".kt")&&f!=="Inference.kt").map(f=>join(fir,f)).sort()
  const renderer=join(work,"Probe.kt")
  writeFileSync(renderer,replaceOne(read(source("../Probe.kt")),"private fun view(","internal fun view("))
  sources.push(path,source("Audit.kt"),source("Compare.kt"),renderer)
  const model=join(repo,"lib/kjs-kmr.jar")
  const dir=join(work,"plugin-"+hash(tools.kotlinVersion+hash(readFileSync(model))+sources.map(read).join("\n")).slice(0,16))
  const registrar=join(dir,"META-INF/services/org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar")
  if (!existsSync(registrar)) {
    mkdirSync(join(dir,"META-INF/services"),{recursive:true})
    await compilePlugin(sources,dir,{...tools,compiler:[...tools.compiler,model]})
    writeFileSync(registrar,"dev.kjs.query.QueryCliRegistrar\n")
  }
  return dir
}

export async function compileBatch(rows,label,snapshot,{mode="stock",emit=false,extra="",live=false,application}={}){
  if(production)assert.equal(mode,"stock","production verification must use the installed evaluator")
  const dir=join(work,label)
  mkdirSync(dir,{recursive:true})
  if (production) writeFileSync(join(dir,"fir-bindings"),"p measure\n")
  const endpoint=relative(process.cwd(),join(dir,"no-socket")), trace=join(dir,"trace.tsv"), audit=join(dir,"audit.tsv")
  const payload=encodeTree(snapshot)
  assert.ok(!existsSync(endpoint))
  assert.ok(Buffer.byteLength(endpoint)<100,"run from repository root")
  const data=hash(payload)+"\n"+payload
  writeFileSync(endpoint+".ir",data,{mode:0o600})
  const src=join(dir,"Usage.kt")
  const probes=rows.map(x=>"fun probe_"+x.name+"() { "+x.invocation+" }").join("\n")+"\n"
  const used=new Set((extra+probes).match(/callback\d+/g)??[])
  const top=prefix.split("\n").reverse().filter(line=>{
    const id=line.match(/^private val (callback\d+) =/)?.[1]
    if(!id)return true
    if(!used.has(id))return false
    for (const name of line.match(/callback\d+/g)) used.add(name)
    return true
  }).reverse().join("\n")
  const text=application??(top+extra+probes)
  writeFileSync(src,text)
  if(rows===cases && !extra) assert.equal(text,old,"stock Kotlin invocations changed")
  const lines=text.split("\n")
  const names=lines.map(l=>l.match(/^fun probe_(\w+)\(/)?.[1])
  const plugin=mode==="stock"?await pluginDir(tools):await researchPlugin()
  writeFileSync(trace,"")
  writeFileSync(audit,"")
  process.env.KJS_INFERENCE_TRACE=trace
  process.env.KJS_AUDIT_LOG=audit
  process.env.KJS_AUDIT_MODE=mode
  delete process.env.KJS_INFERENCE_MODE
  let error=""
  const service=live?await liveWorker():null
  try {
    if (service) assert.equal(hash(read(service.endpoint+".ir")),hash(data),"live/offline snapshots differ")
    const connection={socket:service?.endpoint??endpoint}
    if(!production)connection.shapes=join(dir,"vueAudit.shapes.kt")
    const host=mode==="stock"?tools:{...tools,compiler:[...tools.compiler,join(repo,"lib/kjs-kmr.jar")]}
    await compileKotlin([...generated,src],"vueAudit",dir,join(dir,"out"),plugin,connection,
      {...host,tools:host,kind:application?"library":"klib",discoverOnly:!emit})
  } catch(e) { error=e.message }
  finally { if (service) await service.close() }
  writeFileSync(join(dir,"diagnostics.log"),error)
  assert.ok(!existsSync(endpoint))
  assert.doesNotMatch(error,/path too long/)
  if(live)assert.doesNotMatch(error,/service unavailable|timeout|Malformed TS|Unknown deferred/)
  const errors=new Map()
  for(const match of error.matchAll(/([^/\\\s]+\.kt):(\d+):(\d+): error: (.+)/g)){
    const id=match[1]==="Usage.kt"?names[Number(match[2])-1]:null
    assert.ok(id,"unexpected error "+match[0])
    errors.set(id,[...(errors.get(id)??[]),match[4]])
  }
  if(error&&!errors.size)throw Error(error.slice(0,1300))
  const events=read(trace).trim().split("\n").filter(Boolean).map(s=>s.split("\t"))
  const attempts=events.filter(([,r,,,result,,why])=>["member","expand","plan","failure","typescript"].includes(r)||
    (r==="dynamic"&&why)||result==="failure")
  if(emit){
    assert.equal(error,"",error.slice(0,1000))
    if(!live)assert.equal(attempts.length,0,JSON.stringify(attempts.slice(0,3)))
    else assert.ok(attempts.every(([,route])=>route==="member"||route==="expand"),"unexpected full checker call")
    assert.ok(existsSync(join(dir,"out/vueAudit.klib")))
  }
  const successful=rows.filter(x=>!errors.has(x.name))
  const summary={stage:label,size:rows.length,ok:successful.length,failed:errors.size,attempts:attempts.length,klib:emit,live}
  save(label+".json",{...summary,accepted:successful.map(t=>t.name),errors:Object.fromEntries(errors)})
  console.log(summary)
  return {successful,errors,events}
}
