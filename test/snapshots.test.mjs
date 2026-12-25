import assert from "node:assert/strict"
import test from "node:test"
import { mkdirSync,mkdtempSync,realpathSync,writeFileSync,readFileSync,rmSync,utimesSync,statSync } from "node:fs"
import { dirname,join } from "node:path"
import {tmpdir} from "node:os"
import ts from "typescript"
import {createInference} from "../tool/infer.mjs"
import {ScriptSnapshots} from "../tool/snapshots.mjs"
import {typeContext} from "../tool/typescript.mjs"
import {projectAt} from "../tool/project.mjs"
import {inferenceHost} from "../tool/service.mjs"

function project(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs versioned snapshots-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(name,value)=>{
    const path=join(root,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof value==="string"?value:JSON.stringify(value))
    return path
  }
  put("package.json",{name:"snap",type:"module"})
  const config=put("kotlin.json",{name:"probe",platform:["kotlin","es"]})
  const tsconfig=put("tsconfig.json",{extends:"./base.json",include:["src/**/*.ts"]})
  const settings=put("base.json",{compilerOptions:{strict:true}})
  const lock=put("package-lock.json",{version:1})
  const manifest=put("node_modules/data/package.json",{name:"data",types:"./index.d.ts"})
  const dep=put("node_modules/data/index.d.ts","export type Value = string\n")
  const script=put("src/user.ts","export type Value = import('data').Value\n")
  const local=put("src/ambient.d.ts","declare type Label = number\n")
  const api="export declare function read(): import('./src/user').Value\n"+
    "export declare function constant(): Label\n"+
    "export declare function choose(): string | null\n"+
    "export declare function echo<const K extends string>(key: K): Record<K, number>\n"
  const context=()=>typeContext(projectAt(root))
  return {root,put,api,config,tsconfig,settings,lock,manifest,dep,script,local,context}
}

test("each virtual call has one TS snapshot, with a bounded UTF-16 change range",t=>{
  const f=project(t)
  const service=createInference(f.api,f.root,f.context())
  t.after(()=>service.dispose())
  const {scripts}=service
  const read=file=>scripts.getScriptSnapshot(file)
  const source=read(f.script), library=read(f.dep), boundary=read(scripts.api)
  assert.ok(source && library && boundary)
  const first=service.infer("echo",["key1"])
  const a=read(scripts.probe)
  const version=scripts.getScriptVersion(scripts.probe)
  assert.equal(first,service.infer("echo",["key1"]))
  assert.equal(read(scripts.probe),a)
  assert.equal(scripts.getScriptVersion(scripts.probe),version)
  service.infer("echo",["key2"])
  const b=read(scripts.probe)
  assert.notEqual(a,b)
  const delta=b.getChangeRange(a)
  assert.equal(delta.span.length,1)
  assert.equal(delta.newLength,1)
  assert.equal(read(f.script),source)
  assert.equal(read(f.dep),library)
  assert.equal(read(scripts.api),boundary)
  assert.equal(scripts.entry(f.script).kind,"source")
  assert.equal(scripts.entry(f.dep).kind,"dependency")
  assert.equal(scripts.entry(f.local).kind,"declaration")
  assert.equal(scripts.entry(f.lock).kind,"lock")
  assert.equal(scripts.entry(f.settings).kind,"config")
  assert.equal(scripts.entry(scripts.api).kind,"boundary")
  assert.equal(scripts.entry(scripts.probe).kind,"probe")
  scripts.change("abc📚de")
  const last=read(scripts.probe)
  scripts.change("abc中文de")
  assert.deepEqual(read(scripts.probe).getChangeRange(last),ts.createTextChangeRange(ts.createTextSpan(3,2),2))
  assert.equal(read(scripts.probe).getChangeRange(a),undefined)
})

test("virtual text edits reconstruct the next probe and the last reader releases the file store",()=>{
  const store=new ScriptSnapshots()
  const open=()=>store.open(import.meta.dirname,{},"export const a: string")
  const a=open(), b=open()
  const boundary=a.getScriptSnapshot(a.api)
  const original=b.getScriptSnapshot(b.probe)
  assert.equal(boundary,b.getScriptSnapshot(b.api))
  let text=""
  for (const next of ["abc","abc📚","📚","📚\r\n键","📚\r\n键","开头📚\r\n键","开头键",""]) {
    const before=a.getScriptSnapshot(a.probe)
    a.change(next)
    const after=a.getScriptSnapshot(a.probe)
    if (text===next) assert.equal(before,after)
    else {
      const {span,newLength}=after.getChangeRange(before)
      const replacement=after.getText(span.start,span.start+newLength)
      assert.equal(text.slice(0,span.start)+replacement+text.slice(span.start+span.length),next)
    }
    text=next
  }
  assert.equal(b.getScriptSnapshot(b.probe),original)
  a.dispose()
  assert.equal(b.getScriptSnapshot(b.api),boundary)
  b.dispose()
  const fresh=open()
  assert.notEqual(fresh.getScriptSnapshot(fresh.api),boundary)
  assert.deepEqual(fresh.stats(),{created:1,reused:0})
  fresh.dispose()
})

test("new generations re-read sources, pin old views, and share only immutable text",t=>{
  const f=project(t)
  const store=new ScriptSnapshots()
  const open=(header=f.api,context=f.context())=>{
    const service=createInference(header,f.root,context,store)
    t.after(()=>service.dispose())
    return service
  }
  const snap=(s,file)=>s.scripts.getScriptSnapshot(file)
  const result=(s,fn="read")=>s.infer(fn,[]).type
  const original=open()
  assert.deepEqual(result(original),["String"])
  assert.deepEqual(result(original,"constant"),["Double"])
  assert.deepEqual(result(original,"choose"),["nullable",["String"]])
  const time=statSync(f.dep)
  f.put("node_modules/data/index.d.ts","export type Value = number\n")
  utimesSync(f.dep,time.atime,time.mtime)
  const changed=open()
  assert.deepEqual(result(changed),["Double"])
  assert.deepEqual(result(original),["String"])
  for(const file of [f.script,f.local,f.lock,f.settings,original.scripts.api])
    assert.equal(snap(original,file),snap(changed,file),file)
  assert.notEqual(snap(original,f.dep),snap(changed,f.dep))
  assert.notEqual(snap(original,original.scripts.probe),snap(changed,changed.scripts.probe))
  f.put("src/ambient.d.ts","declare type Label = boolean\n")
  f.put("src/user.ts","export type Value = boolean\n")
  const source=open()
  assert.deepEqual(result(source),["Boolean"])
  assert.deepEqual(result(source,"constant"),["Boolean"])
  assert.notEqual(snap(source,f.script),snap(changed,f.script))
  assert.notEqual(snap(source,f.local),snap(changed,f.local))
  f.put("base.json",{compilerOptions:{strict:true,strictNullChecks:false}})
  f.put("package-lock.json",{version:2})
  const options=open()
  assert.deepEqual(result(options,"choose"),["String"])
  assert.notEqual(snap(source,f.settings),snap(options,f.settings))
  assert.notEqual(snap(source,f.lock),snap(options,f.lock))
  assert.equal(snap(source,f.script),snap(options,f.script))
  const name=join(f.root,"local.d.ts")
  const code="export declare function test(): import('./local').Value"
  const generated=open(code,{...f.context(),declarations:{[name]:"export type Value=string"}})
  const next=open(code,{...f.context(),declarations:{[name]:"export type Value=number"}})
  assert.equal(next.scripts.entry(name).kind,"generated")
  assert.notEqual(snap(generated,name),snap(next,name))
  assert.deepEqual(result(generated,"test"),["String"])
  assert.deepEqual(result(next,"test"),["Double"])
  assert.equal(snap(generated,generated.scripts.api),snap(next,next.scripts.api))
})

test("the inference worker can reject a new project, roll back, then redirect a package",async t=>{
  const f=project(t)
  const host=inferenceHost()
  t.after(()=>host.close())
  const open=()=>host.open(f.api,f.root,f.context())
  const version=async(s,file)=>(await s.versions()).find(r=>r.file===file)?.version
  const a=await open()
  const first=readFileSync(a.endpoint+".ir","utf8")
  assert.equal(a.snapshots.reused,0)
  assert.ok(await version(a,f.dep))
  f.put("src/user.ts","export type Value = undefined")
  await assert.rejects(host.open("export declare const a: BadType",f.root,f.context()),/BadType/)
  f.put("src/user.ts","export type Value = import('data').Value\n")
  const b=await open()
  assert.ok(b.snapshots.reused>0)
  assert.equal(b.snapshots.created,0)
  assert.notEqual(a.endpoint,b.endpoint)
  assert.equal(await version(a,f.script),await version(b,f.script))
  const replacement=f.put("node_modules/data/next.d.ts","export type Value = boolean")
  f.put("node_modules/data/package.json",{name:"data",types:"./next.d.ts"})
  f.put("package-lock.json",{version:3})
  const c=await open()
  assert.ok(await version(c,replacement))
  assert.equal(await version(c,f.dep),undefined)
  assert.notEqual(await version(c,f.lock),await version(a,f.lock))
  assert.notEqual(await version(c,f.manifest),await version(a,f.manifest))
  assert.equal(await version(c,f.script),await version(a,f.script))
  assert.equal(readFileSync(a.endpoint+".ir","utf8"),first)
  assert.notEqual(readFileSync(c.endpoint+".ir","utf8"),first)
  await c.close()
  await b.close()
  assert.equal(readFileSync(a.endpoint+".ir","utf8"),first)
  await a.close()
})
