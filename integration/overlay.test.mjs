import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as pause } from "node:timers/promises"
import { build, createServer } from "vite"
import { stageShelf } from "../scripts/shelf-project.mjs"

test("Vite serves a broken shelf, replays native diagnostics, and recovers from edits and exact undos",async t=>{
  const root = realpathSync(mkdtempSync(join(tmpdir(),"kjs overlay ")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  stageShelf(root,true,true,true)
  execFileSync("npm",["install","--include=dev","--ignore-scripts","--no-fund","--no-audit"],{cwd:root})
  const source = join(root,"src/HeaderTitle.kt"), api=join(root,"src/catalog.ts")
  const good = readFileSync(source,"utf8"), catalog=readFileSync(api,"utf8")
  const bad = good.replace('"私人阅读空间"',"noSuchTitle()")
  const leaf = join(root,".kjs/dev/kotlin_shelf/shelf/HeaderTitle.mjs")
  const stamp = ()=>statSync(leaf,{bigint:true}).mtimeNs
  const opts = {root,logLevel:"silent",base:"/shelf/"}
  writeFileSync(source,bad)
  const server=await createServer({...opts,server:{host:"127.0.0.1",port:0}})
  let socket
  try {
    await server.listen()
    const url = server.resolvedUrls.local[0]
    const html = async()=> (await fetch(url)).text()
    const shell=await html()
    assert.match(shell,/data-kjs-waiting/)
    assert.match(shell,/\/shelf\/@vite\/client/)
    assert.doesNotMatch(shell,/src\/main.ts/)
    const events=[]
    socket=new WebSocket(url.replace("http:","ws:")+"?token="+server.config.webSocketToken,"vite-hmr")
    socket.addEventListener("message",e=>events.push(JSON.parse(e.data)))
    const wait = async (test,from=0) => {
      for (let i=0;i<1200;i++) {
        const result=events.slice(from).find(test)
        if (result) return result
        await pause(50)
      }
      assert.fail("No matching Vite event: "+JSON.stringify(events.slice(from).slice(-4)))
    }
    const error = data=>data.type==="error"
    const recovered = data=>data.type==="custom" && data.event==="kjs:recovered"
    await wait(data=>data.type==="connected")
    const from=events.length
    socket.send(JSON.stringify({type:"custom",event:"kjs:diagnostics",data:{waiting:true}}))
    const {err}=await wait(error,from)
    assert.deepEqual(err.loc,{file:source,line:3,column:42})
    assert.equal(err.plugin,"kjs:kotlin-js")
    assert.match(err.frame,/^> 3 \| .*noSuchTitle\(\).*\n *\| +\^{11}/m)
    assert.equal(err.stack,"")
    assert.doesNotMatch(err.message,/node_modules|\.mjs|at Worker/)
    const edit = async (path,input,check)=>{
      const mark=events.length
      writeFileSync(path,input)
      return wait(check,mark)
    }
    await edit(source,good,d=>d.type==="full-reload")
    assert.match(await html(),/src\/main.ts/)
    const start=events.length, first=stamp()
    await edit(source,bad,error)
    await edit(source,good,recovered)
    assert.equal(stamp(),first)
    // This malformed extra declaration forces a full contract check. Keep
    // the working FIR session for the subsequent body-only fix.
    const malformed=await edit(source,good+"\nfun unfinished(\n",error)
    assert.equal(malformed.err.loc.file,source)
    assert.equal(stamp(),first)
    await edit(source,good.replace("私人阅读空间","恢复后"),recovered)
    assert.notEqual(stamp(),first)
    const updated=stamp()
    const broken=await edit(api,catalog.replace("percentage(page,",'percentage("bad",'),error)
    assert.equal(broken.err.loc.file,api)
    assert.match(broken.err.message,/TS2345/)
    await edit(api,catalog,recovered)
    assert.equal(stamp(),updated)
    assert.equal(events.slice(start).some(e=>e.type==="full-reload"),false)
  } finally {
    socket?.close()
    await server.close()
  }
  writeFileSync(source,bad)
  await assert.rejects(build({...opts,build:{write:false}}),/noSuchTitle/)
})
