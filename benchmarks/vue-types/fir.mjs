import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs"
import { resolve, join } from "node:path"
import assert from "node:assert/strict"
import { calls } from "./calls.mjs"
import { projectAt } from "../../tool/project.mjs"
import { typeContext } from "../../tool/typescript.mjs"
import { generate } from "../../tool/api.mjs"
import { compileWithInference, pluginDir } from "../../tool/compiler.mjs"
import { startInference } from "../../tool/service.mjs"
import { compileKotlin } from "../../lib/kotlin.js"
import { provision } from "../../lib/toolchain.js"
import { unzipSync } from "fflate"

const repo = resolve(import.meta.dirname, "../..")
const outDir = join(repo,".kjs/vue-study")
mkdirSync(outDir,{recursive:true})
const project = projectAt(join(repo,"examples/type-system"))
const tools = await provision(project.tools)
const work = mkdtempSync(join(outDir,"compile-"))
const npm = { vue:{ package:"vue" } }
const read = path=>readFileSync(path,"utf8")
// Only the isolated 0.14 audit in fallback/run.mjs uses the original ABI.
const archived = JSON.parse(read(join(repo,"package.json"))).version === "0.14.0-generics.1"
const out = (name,value)=>writeFileSync(join(outDir,name),value)
const fixtures = new Map()
const functions = new Map()
const contract = read(join(project.src,"Types.kt")).replace(/\r\n?/g,"\n").split('"""')[1]
const ns = "dev.kjs.npm.vue."
function kType([kind,...rest]){
  if(kind==="function") return "(" + rest.slice(1,-1).map(kType).join(", ") + ") -> " + kType(rest.at(-1))
  return {string:"String",void:"Unit",number:"Double",boolean:"Boolean",unknown:"Any?"}[kind]
}
function emit(tree){
  const [kind,text,...parts]=tree
  switch(kind){
    case "text": return JSON.stringify(text)
    case "string": return "textArg"
    case "numeric": return text + ".0"
    case "number": return "numArg"
    case "bool": return text
    case "boolean": return "boolArg"
    case "null": return "null"
    case "undefined": return "undefined"
    case "void": return "Unit"
    case "array": return "arrayOf(numArg)"
    case "list": return parts.length ? "arrayOf("+parts.map(emit).join(", ")+")" : "arrayOf<Any?>()"
    case "record": return "obj("+parts.map(([,key,child])=>JSON.stringify(key)+" to "+emit(child)).join(", ")+")"
    case "function": {
      const body=emit(parts.at(-1))
      const params=parts.slice(0,-1).map(p=>"_: "+kType(p)).join(", ")
      const code="{ "+(params?params+" -> ":"")+body+" }"
      if (!functions.has(code)) functions.set(code, "callback"+functions.size)
      return functions.get(code)
    }
    case "from":return ns+text+"("+parts.map(emit).join(", ")+")"
    case "fixture":fixtures.set(text,parts[0][1]);return "dev.kjs.tables.sample_"+text+"()"
    default:throw Error(kind)
  }
}

const examples = calls.filter(c=>c.scope==="call").map(({name,args})=>{
  const values=args.map(emit)
  // K2 needs a context to ignore unused JS callback parameters.
  if (["watch","onRenderTracked","onRenderTriggered","watchEffect","watchPostEffect","watchSyncEffect","withKeys","withModifiers","onErrorCaptured"].includes(name)){
    const slot = name==="watch"?1:0
    values[slot] = name==="watch"?"{ _, _ -> Unit }":name==="onErrorCaptured"?"{ -> true }":"{ -> Unit }"
  }
  return {name, invocation:ns+name+"("+values.join(", ")+")"}
})
const preamble=`package measure

import dev.kjs.JsSignature
import dev.kjs.jsinfer

@JsSignature("""${contract}""")
external fun obj(vararg args: Pair<dynamic,dynamic>): jsinfer
private val textArg = "hello"
private val numArg = 2.0
private val boolArg = true
${[...functions].map(([body,name])=>"private val "+name+" = "+body).join("\n")}
`
const names = [...fixtures].map(([key,type])=>"export declare function sample_"+key+"(): "+type)
const apiSource=join(work,"inputs.ts")
writeFileSync(apiSource,'import type * as V from "vue"\n'+names.join("\n"))
const context = {...typeContext(project),root:repo,npm,contracts:[contract]}
const api=generate(apiSource,npm,{context,vite:true})
const bindings = [api.kotlin,api.npm.get("vue")]
if (archived) bindings.push(read(join(repo,"tool/JsSignature.kt")))
api.files = bindings.map((code,i)=>{
  const file=join(work,"Generated"+i+".kt")
  writeFileSync(file,code)
  return file
})

async function compile(cases, stage, fallback="typescript", discoverOnly=false) {
  const src=join(work,"Usage.kt")
  const probes=cases.map(x=>"fun probe_"+x.name+"() { "+x.invocation+" }").join("\n")+"\n"
  const used = new Set(probes.match(/callback\d+/g)??[])
  const decls = preamble.split("\n").reverse().filter(line => {
    const match=line.match(/^private val (callback\d+) =/)
    if (!match) return true
    if (!used.has(match[1])) return false
    for(const cb of line.match(/callback\d+/g)) used.add(cb)
    return true
  }).reverse().join("\n")
  const text=decls+"\n"+probes
  const lines=text.split("\n")
  const names=lines.map(line=>line.match(/^fun probe_(\w+)\(/)?.[1])
  writeFileSync(src,text)
  out(stage+".kt",text)
  const dir=join(work,stage)
  mkdirSync(dir)
  if (!archived) writeFileSync(join(dir,"fir-bindings"),"p measure\n")
  const trace=join(dir,"trace.tsv")
  process.env.KJS_INFERENCE_TRACE=trace
  let error=""
  try {
    const flags={...tools,tools,kind:"klib",discoverOnly}
    if (stage==="detached") {
      const service=await startInference(api.header,...(archived?[undefined]:[]),api.base,context)
      const socket=join(dir,"no-socket")
      try { copyFileSync(service.endpoint+".ir",socket+".ir") }
      finally { await service.close() }
      assert.ok(!existsSync(socket) && !existsSync(service.endpoint))
      await compileKotlin([...api.files,src],"vueSurvey",dir,join(dir,"out"),await pluginDir(tools),
        archived ? {socket,shapes:join(dir,"vueSurvey.shapes.kt")} : {socket},flags)
    } else {
      await compileWithInference({...api,context:{...context,fallback}},[src],"vueSurvey",dir,join(dir,"out"),flags)
    }
  } catch(e) {error=e.message}
  out(stage+".log",error)
  if(!archived)assert.ok(!existsSync(join(dir,"vueSurvey.shapes.kt")))
  if(!existsSync(trace)) throw Error(error.slice(0,1300)||"missing trace")
  out(stage+".tsv",read(trace))
  const errors = new Map()
  for (const match of error.matchAll(/([^/\\\s]+\.kt):(\d+):(\d+): error: (.+)/g)) {
    const name=match[1]==="Usage.kt"?names[Number(match[2])-1]:null
    if(!name) throw Error("Diagnostic outside the sample: "+match[0])
    const msg=match[4]
    errors.set(name,[...(errors.get(name)??[]),msg])
  }
  if(error&&!errors.size) throw Error(error.slice(0,1550))
  const events=read(trace).trim().split("\n").map(row=>{
    const [stage,route,fn,key,result,,why,file,pos]=row.split("\t")
    return {stage,route,fn,key,result,why,file,pos:Number(pos)}
  })
  const lookup = new Map(events.filter(x=>x.stage==="resolve"&&x.route!=="cache").map(x=>[x.key,x]))
  const checker = e => e.route==="typescript" || e.route==="dynamic" && !!e.why
  const log=cases.map(x=>{
    const line=names.indexOf(x.name)
    const target=ns+x.name+"("
    const start=lines.slice(0,line).join("\n").length+1+lines[line].indexOf(target)
    const trace=events.filter(ev=>ev.stage==="resolve"&&ev.fn==="vue."+x.name&&ev.pos===start)
    const resolved=trace.map(ev=>ev.route==="cache"?lookup.get(ev.key):ev)
    assert.ok(resolved.every(Boolean),"missing cache origin "+x.name)
    const routes=[...new Set(resolved.map(ev=>ev.route))]
    const reasons=[...new Set(resolved.filter(checker).map(ev=>ev.why))]
    return {...x,errors:errors.get(x.name)??[],routes, reasons, results:[...new Set(trace.map(ev=>ev.result))]}
  })
  out(stage+".json",JSON.stringify(log,null,2)+"\n")
  if(["accepted","strictPass","detached"].includes(stage)){
    assert.equal(error,"")
    const contents=unzipSync(readFileSync(join(dir,"out/vueSurvey.klib")))
    if(!archived){
      assert.ok(!Object.keys(contents).some(n=>n.includes("package_dev.kjs.projections")))
      for(const bytes of Object.values(contents))
        assert.doesNotMatch(Buffer.from(bytes).toString("latin1"),/(?:Shape|Deferred)_[0-9a-f]{24}/)
    }
  }
  console.log(stage,{total:cases.length, frontendOK:cases.length-errors.size, rejected:errors.size,
    klib:existsSync(join(dir,"out/vueSurvey.klib")),withoutTrace:log.filter(x=>!x.routes.length).map(x=>x.name)})
  return log
}
try {
  delete process.env.KJS_INFERENCE_MODE
  const result=await compile(examples,"survey","typescript",true)
  const accepted=result.filter(r=>!r.errors.length)
  // Include every accepted call, including Function-valued handles. Any
  // generated-declaration diagnostic must fail the combined KLIB check.
  await compile(accepted,"accepted")
  const noRequest = r => !r.errors.length && r.routes.length && !r.reasons.length &&
    r.routes.every(k=>["local","prepared","dynamic"].includes(k))
  const local = result.filter(noRequest)
  const strict = await compile(local,"strict","error",true)
  await compile(strict.filter(r=>!r.errors.length),"strictPass","error")
  const proof=await compile(local,"detached")
  assert.ok(proof.every(noRequest))
} finally { rmSync(work,{force:true,recursive:true}) }
