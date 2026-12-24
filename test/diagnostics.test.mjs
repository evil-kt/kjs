import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { diagnostics, viteDiagnostic } from "../tool/diagnostics.mjs"
import { editorMiddleware } from "../tool/idea-navigation.mjs"

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"kjs errors ")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const src=join(root,"src")
  mkdirSync(src)
  const file=join(src,"Header.kt")
  writeFileSync(file,'package shelf\r\n\r\nfun title() = unknown()\r\n')
  const script=join(src,"entry.ts")
  writeFileSync(script,'const x: number = "oops"\n')
  const project={root,roots:[src],include:["src/**/*.kt"],exclude:[],config:{}}
  return {project,file,script}
}

test("K2 source ranges become a clickable 1-based Vite location and code frame without Node stacks", t=>{
  const {project,file}=fixture(t)
  const error=Object.assign(new Error("compiler output"),{location:{file,line:3,column:15,endLine:3,endColumn:22,message:"Unresolved reference 'unknown'."}})
  const err=viteDiagnostic(project,error)
  assert.deepEqual(err.loc,{file,line:3,column:15})
  assert.equal(err.id,file)
  assert.equal(err.message,"Unresolved reference 'unknown'.")
  assert.equal(err.stack,"")
  assert.match(err.frame,/> 3 \| fun title\(\) = unknown\(\)\n    \| {15}\^{7}\n/)
  assert.doesNotMatch(err.frame,/\r/)
})

test("Kotlin CLI and TS diagnostics resolve only files in the active project", t=>{
  const {project,file,script}=fixture(t)
  const kt=viteDiagnostic(project,new Error("Kotlin/JS frontend failed\n"+file+":3:15: error: no such name"))
  assert.equal(kt.loc.file,file)
  assert.equal(kt.message,"no such name")
  const ts=viteDiagnostic(project,new Error("TypeScript check failed\nsrc/entry.ts(1,7): error TS2322: bad assignment"))
  assert.deepEqual(ts.loc,{file:script,line:1,column:7})
  assert.match(ts.message,/TS2322/)
  const other=join(project.root,"excluded.kt")
  writeFileSync(other,"private data")
  const fallback=viteDiagnostic(project,new Error(other+":1:1: error: failed"))
  assert.equal(fallback.loc,undefined)
  assert.equal(fallback.frame,undefined)
  assert.doesNotMatch(JSON.stringify(fallback),/private data/)
})

test("a late client receives the outstanding error and an exact undo sends one recovery event",t=>{
  const {project,file}=fixture(t)
  const events=[], listeners=new Map()
  const issues=diagnostics()
  const ws={on:(key,fn)=>listeners.set(key,fn),send:data=>events.push(data)}
  issues.connect({ws,config:{logger:{error(){}}}})
  issues.report(project,new Error(file+":3:15: error: bad"))
  listeners.get("kjs:diagnostics")({waiting:true},ws)
  assert.deepEqual(events.map(e=>e.type),["error","error"])
  assert.deepEqual(events[0].err.loc,events[1].err.loc)
  issues.recovered(project)
  issues.recovered(project)
  assert.equal(events.length,3)
  assert.equal(events[2].event,"kjs:recovered")
  listeners.get("kjs:diagnostics")({waiting:true},ws)
  assert.equal(events.at(-1).type,"full-reload")
})

test("IDEA navigation only handles active locations from a local Vite page", async t=>{
  const {project,file}=fixture(t)
  const handler=editorMiddleware({config:{base:"/demo/",root:project.root}},()=>[{file,line:3,column:15}])
  const req={url:"/demo/__open-in-editor?file="+encodeURIComponent(file+":3:15"),method:"GET",socket:{remoteAddress:"127.0.0.1"},headers:{"sec-fetch-site":"cross-site"}}
  const res={writeHead(status){return {end(){res.status=status}}}}
  await handler(req,res,()=>assert.fail("cross-site navigation"))
  assert.equal(res.status,403)
  let forwarded=0
  await handler({...req,url:req.url+"4"},res,()=>forwarded++)
  await handler({...req,headers:{"sec-fetch-site":"same-origin"}},res,()=>forwarded++)
  assert.equal(forwarded,2)
})
