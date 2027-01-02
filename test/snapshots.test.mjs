import assert from "node:assert/strict"
import {spawnSync} from "node:child_process"
import test from "node:test"
import {createConnection} from "node:net"
import {once} from "node:events"
import { mkdirSync,mkdtempSync,realpathSync,writeFileSync,readFileSync,rmSync,utimesSync,statSync } from "node:fs"
import { dirname,join } from "node:path"
import {tmpdir} from "node:os"
import ts from "typescript"
import {createInference} from "../tool/infer.mjs"
import {ScriptSnapshots} from "../tool/snapshots.mjs"
import {typeContext} from "../tool/typescript.mjs"
import {projectAt} from "../tool/project.mjs"
import {inferenceHost} from "../tool/service.mjs"
import {version,encodeTree,node} from "../tool/type-ir.mjs"

function openRequest(endpoint,input) {
  const win=process.platform==="win32"
  const [port,key]=win ? readFileSync(endpoint,"utf8").split(" ") : []
  const socket=createConnection(win ? {host:"127.0.0.1",port:Number(port)} : endpoint)
  socket.write((win ? key+" " : "")+JSON.stringify({version,environment:"web",...input})+"\n")
  return socket
}

async function probe(endpoint,input) {
  const socket=openRequest(endpoint,input)
  let response=""
  for await (const chunk of socket.setEncoding("utf8")) response+=chunk
  return response
}

test("detached snapshots defer the worker, join concurrent misses and isolate sessions", async t=>{
  const host=inferenceHost()
  t.after(()=>host.close())
  const options={environment:"web",projectionModule:"books",roots:[],contracts:[]}
  const session=await host.open("",process.cwd(),options)
  const next=await host.open("",process.cwd(),options)
  const bytes=readFileSync(session.endpoint+".ir","utf8")
  assert.equal(session.snapshots,null)
  assert.deepEqual(await session.versions(),[])
  assert.equal(await probe(session.endpoint,{op:"imports",name:"npm.empty"}),encodeTree(node("imports")))
  assert.match(await probe(session.endpoint,{op:"plan",environment:"stale"}),/Mismatched TS snapshot/)
  assert.deepEqual(host.stats(),{workers:0,queries:0,joined:0,cancelled:0})
  const query={op:"plan",signature:"(x: string): string"}
  const replies=await Promise.all(Array.from({length:5},()=>probe(session.endpoint,query)))
  assert.equal(new Set(replies).size,1)
  assert.match(replies[0],/^plan:/)
  assert.deepEqual(host.stats(),{workers:1,queries:1,joined:4,cancelled:0})
  assert.deepEqual(await next.versions(),[])
  assert.equal(await probe(next.endpoint,query),replies[0])
  assert.deepEqual(host.stats(),{workers:1,queries:2,joined:4,cancelled:0})
  assert.equal(readFileSync(session.endpoint+".ir","utf8"),bytes)
  await session.close()
  await assert.rejects(probe(session.endpoint,query),/ENOENT|ECONNREFUSED/)
  assert.equal(await probe(next.endpoint,query),replies[0])
  await next.close()
})

test("cancelling one reader preserves its peer, cancelling the last retires the job",async t=>{
  const host=inferenceHost()
  t.after(()=>host.close())
  const {endpoint}=await host.open("",process.cwd(),{environment:"web",projectionModule:"books"})
  const keep={op:"plan",signature:"(x:string): string"}
  const discard={op:"plan",signature:"(n:number): number"}
  function pending(input) {
    return openRequest(endpoint,input)
  }
  const first=pending(keep), last=pending(discard)
  const answer=probe(endpoint,keep)
  await t.waitFor(()=>assert.deepEqual(host.stats(),{workers:1,queries:2,joined:1,cancelled:0}))
  first.destroy()
  last.destroy()
  await t.waitFor(()=>assert.equal(host.stats().cancelled,2))
  const again=probe(endpoint,discard)
  const [text,number]=await Promise.all([answer,again])
  assert.match(text,/^plan:/)
  assert.match(number,/^plan:/)
  assert.notEqual(text,number)
  assert.deepEqual(host.stats(),{workers:1,queries:3,joined:1,cancelled:2})
})

test("a slow cold query returns a diagnostic and its late reply is discarded",async t=>{
  const host=inferenceHost({queryTimeoutMs:50})
  t.after(()=>host.close())
  const session=await host.open("",process.cwd(),{environment:"web",projectionModule:"books"})
  const query={op:"plan",signature:"(x:string): string"}
  assert.match(await probe(session.endpoint,query),/^failure:.*timed out/)
  await session.versions() // barrier after the old worker reply
  assert.match(await probe(session.endpoint,query),/^plan:/)
  assert.deepEqual(host.stats(),{workers:1,queries:2,joined:0,cancelled:1})
})

test("a stopped checker rejects its in-flight request and the next query starts a fresh worker", async t=>{
  const host=inferenceHost()
  t.after(()=>host.close())
  const session=await host.open("",process.cwd(),{environment:"web",projectionModule:"books"})
  const query={op:"plan",signature:"(value:number): number"}
  const created=once(process,"worker",{signal:AbortSignal.timeout(5000)})
  const interrupted=probe(session.endpoint,query)
  const [worker]=await created
  await worker.terminate()
  assert.match(await interrupted,/^failure:.*worker stopped/)
  const retry=await probe(session.endpoint,query)
  assert.match(retry,/^plan:/)
  assert.deepEqual(host.stats(),{workers:2,queries:2,joined:0,cancelled:0})
  await host.close()
  await assert.rejects(host.open("",process.cwd(),{projectionModule:"next"}),/closed/)
})

test("推断服务只响应当前会话的请求，关闭会话时清理连接信息",async t=>{
  const host=inferenceHost()
  t.after(()=>host.close())
  const {endpoint,close}=await host.open("",import.meta.dirname,{projectionModule:"test"})
  const win=process.platform==="win32"
  const [port,key]=win ? readFileSync(endpoint,"utf8").split(" ") : []
  const query=prefix=>new Promise((resolve,reject)=>{
    const socket=createConnection(win ? {host:"127.0.0.1",port:Number(port)} : endpoint)
    let reply=""
    socket.setEncoding("utf8")
    socket.on("error",reject)
    socket.on("data",chunk=>reply+=chunk)
    socket.on("end",()=>resolve(reply))
    socket.write(prefix+JSON.stringify({op:"imports",name:"npm",environment:"main",version})+"\n")
  })
  if (win) {
    assert.match(key,/^[0-9a-f]{64}$/)
    assert.equal(await query("wrong "),"")
  }
  assert.equal(await query(win ? key+" " : ""),"imports:0:0:")
  await close()
  assert.throws(()=>statSync(endpoint+".ir"),{code:"ENOENT"})
  assert.throws(()=>statSync(endpoint),{code:"ENOENT"})
})

test("Windows 推断宿主异常退出后不留下连接凭证和类型快照",{skip:process.platform!=="win32"},t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs inference exit ")))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  // 分别覆盖宿主本地监听和检查器线程监听。只结束这个专用子进程，不执行 close 或退出回调。
  const program=`
    import {inferenceHost} from ${JSON.stringify(new URL("../tool/service.mjs",import.meta.url).href)}
    import {statSync,writeFileSync} from "node:fs"
    const host=inferenceHost()
    const local=await host.open("",process.cwd(),{projectionModule:"local"})
    const remote=await host.open("",process.cwd(),{environment:"web"})
    const files=[local,remote].flatMap(s=>[s.endpoint,s.endpoint+".ir"])
    for(const file of files) if(!statSync(file).size) throw Error("Missing session data")
    writeFileSync("paths.json",JSON.stringify(files))
    process.kill(process.pid,"SIGKILL")
  `
  const result=spawnSync(process.execPath,["--input-type=module","-e",program],{
    cwd:root,env:{...process.env,TEMP:root,TMP:root},windowsHide:true,encoding:"utf8",timeout:30000
  })
  assert.ifError(result.error)
  assert.notEqual(result.status,0)
  const files=JSON.parse(readFileSync(join(root,"paths.json"),"utf8"))
  assert.equal(new Set(files).size,4)
  assert.deepEqual(files.filter(file=>statSync(file,{throwIfNoEntry:false})),[])
})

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
