import assert from "node:assert/strict"
import {readFileSync,mkdtempSync,mkdirSync,rmSync,writeFileSync} from "node:fs"
import {join,resolve} from "node:path"
import {pathToFileURL} from "node:url"
import {createInference} from "../../tool/infer.mjs"
import {ScriptSnapshots} from "../../tool/snapshots.mjs"

const root=resolve(import.meta.dirname,"../..")
const sources={current:createInference}
if(process.argv[2]) {
  // A locally unpacked, trusted CLI, using the same TS 6 installation.
  const file=resolve(process.argv[2],"tool/infer.mjs")
  sources.prior=(await import(pathToFileURL(file))).createInference
}
const header=readFileSync(join(root,"integration/types.d.ts"),"utf8")+'\nexport * as vue from "vue"\n'
const signature=readFileSync(join(root,"examples/kvue-jso/src/Jso.kt"),"utf8").split('"""')[1]
const options={npm:{vue:{package:"vue",exports:["ref","reactive","computed","watch"]}}}
const values=new Map(),results=[]
function run(make,name,round) {
  const compiler=make(header,root,options)
  try {
    compiler.plan()
    const operations={
      signals:i=>compiler.infer("keys",["key"+i]),
      jso:i=>compiler.infer("create",[{type:"pair",left:"name",right:"text"+i}],signature)
    }
    for(const [work,call] of Object.entries(operations)) {
      for(let i=0;i<32;i++) call("warm"+i)
      const inputs=Array.from({length:160},(_,i)=>i)
      const start=performance.now()
      const outputs=inputs.map(call)
      const ms=performance.now()-start
      for(const item of outputs) assert.ok(item.type,item.error)
      if(!values.has(work)) values.set(work,outputs)
      else assert.deepEqual(outputs,values.get(work))
      results.push({name,round,work,ms:+ms.toFixed(1)})
    }
  } finally {compiler.dispose()}
}
for(let round=1;round<=5;round++){
  const jobs=Object.entries(sources)
  if(round%2===0) jobs.reverse()
  for(const [name,make] of jobs) run(make,name,round)
}
console.table(results)
const parent=join(root,".kjs")
mkdirSync(parent,{recursive:true})
const base=mkdtempSync(join(parent,"snapshot-bench-"))
const file=join(base,"model.d.ts")
const store=new ScriptSnapshots(),active=[]
try {
  const code=header+'export declare function latest():import("./model.js").Entry'
  for(const version of ["string","number","number"]){
    writeFileSync(file,"export type Entry="+version)
    const service=createInference(code,base,options,store)
    active.push(service)
    const result=service.infer("latest",[]).type
    assert.deepEqual(result,[version==="string"?"String":"Double"])
    console.log(version,service.scripts.stats())
    if(active.length>1) assert.deepEqual(active[0].infer("latest",[]).type,["String"])
  }
  assert.equal(active[1].scripts.stats().created,1)
  assert.equal(active[2].scripts.stats().created,0)
} finally {
  for (const compiler of active) compiler.dispose()
  rmSync(base,{recursive:true,force:true})
}
const out=join(parent,"snapshot-calls.csv")
writeFileSync(out,"version,round,workload,ms\n"+results.map(row=>Object.values(row).join(",")).join("\n")+"\n")
console.log("Outputs agree for every call. Results at",out)
