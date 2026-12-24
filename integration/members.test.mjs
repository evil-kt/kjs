import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { setTimeout as pause } from "node:timers/promises"
import { createServer } from "vite"
import { stageShelf } from "../scripts/shelf-project.mjs"
import { treeShelf, memberEdits } from "../scripts/shelf-tree.mjs"

test("Vite selects the right real shelf factories for member edits, including recovery and shared callers",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs members ")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  stageShelf(root,true,true,true)
  treeShelf(root)
  execFileSync("npm",["install","--include=dev","--no-fund","--no-audit","--ignore-scripts"],{cwd:root})
  const server=await createServer({root,logLevel:"silent",base:"/shelf/",server:{host:"127.0.0.1",port:0}})
  const api=server.config.plugins.find(p=>p.name==="kjs:kotlin-js").api
  const provider=join(root,"src/Presentation.kt"), cover=join(root,"src/BookCover.kt")
  const original=readFileSync(provider,"utf8"), originalCover=readFileSync(cover,"utf8")
  const views=["BookCover","ShelfHeader"]
  const files=views.flatMap(name=>[name+"KVueGenerated",name]).concat(["HeaderTitle","Presentation"])
  const transform=async ()=>{
    for (const name of files)
      await server.environments.client.transformRequest("/.kjs/dev/kotlin_shelf/shelf/"+name+".mjs")
  }
  let socket
  try {
    await server.listen()
    await transform()
    const url=server.resolvedUrls.local[0]
    const events=[]
    socket=new WebSocket(url.replace("http:","ws:")+"?token="+server.config.webSocketToken,"vite-hmr")
    socket.addEventListener("message",e=>events.push(JSON.parse(e.data)))
    async function waitFor(from,condition) {
      for(let i=0;i<1200;i++){
        const found=events.slice(from).find(condition)
        if (found) return found
        await pause(25)
      }
      assert.fail("No Vite update after the edit: "+JSON.stringify(events.slice(-3)))
    }
    await waitFor(0,e=>e.type==="connected")
    async function update(file,source,expected) {
      const start=events.length
      writeFileSync(file,source)
      const event=await waitFor(start,e=>["update","error","full-reload"].includes(e.type))
      if (!expected) {
        assert.equal(event.type,"error")
        assert.match(event.err.message,/missingLabel/)
        return
      }
      assert.equal(event.type,"update",JSON.stringify(event))
      assert.deepEqual(event.updates.map(u=>basename(u.acceptedPath,".mjs")).sort(),expected)
      assert.deepEqual(event.updates.map(u=>basename(u.path)).sort(),expected.map(n=>n+"KVueGenerated.mjs"))
      const stats=await api.lastBuildStats()
      assert.equal(stats.mode,"incremental")
      await transform()
      return stats
    }
    for (const edit of memberEdits(1)) {
      const active=edit.kind==="shared" ? views : [edit.kind==="cover"?"BookCover":"ShelfHeader"]
      const stats=await update(provider,edit.source,active)
      assert.equal(stats.member.owner,"shelf.LabelsForShelf")
      if (edit.kind!=="shared") {
        assert.deepEqual(stats.member.skipped.map(p=>basename(p)),[edit.kind==="cover"?"HeaderTitle.mjs":"BookCover.mjs"])
        assert.deepEqual(stats.member.changed,[edit.kind==="cover"?"cover":"title"])
      } else if (edit.i) {
        assert.deepEqual(stats.member.changed,["title"])
        assert.deepEqual(stats.member.affected.toSorted(),["cover","title"])
      }
    }
    await update(provider,original,views)
    await update(provider,original.replace('value + ""',"missingLabel(value)"),null)
    const repaired=await update(provider,original.replace('value + ""','value + "!"'),["ShelfHeader"])
    assert.deepEqual(repaired.files,["Presentation.kt"])
    // A fresh K2 lookup must replace the old dependency after the caller is edited.
    await update(cover,originalCover.replace("LabelsForShelf().cover(","LabelsForShelf().title("),["BookCover"])
    await update(provider,original,views)
    await update(cover,originalCover,["BookCover"])
    await update(provider,original.replace('value + ""','value + "?"'),["ShelfHeader"])
    const header=join(root,"src/HeaderTitle.kt"), direct=readFileSync(header,"utf8")
    await update(header,direct.replace("LabelsForShelf().title","LabelsForShelf().let { labels -> labels.title")
      .trimEnd()+" }\n",["ShelfHeader"])
    const escaped=await update(provider,original,views)
    assert.equal(escaped.member,undefined)
    await update(header,direct,["ShelfHeader"])
    // A field can change initialization and instance lifetime. Fall back to Vite.
    const stateful=original.replace("fun title", 'val mark: String = "?"\n    fun title')
    await update(provider,stateful,views)
    const stats=await update(provider,stateful.replace('value + ""',"value + mark"),views)
    assert.equal(stats.member,undefined)
    assert.ok(!events.some(e=>e.type==="full-reload"))
  } finally {
    socket?.close()
    await server.close()
  }
})
