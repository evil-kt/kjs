import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { setTimeout as pause } from "node:timers/promises"
import { createServer } from "vite"
import { stageShelf } from "../scripts/shelf-project.mjs"
import { treeShelf, memberEdits } from "../scripts/shelf-tree.mjs"

async function shelf(t,prepare,exercise) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs members ")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  stageShelf(root,{direct:true})
  treeShelf(root)
  const scripts=prepare?.(root)??[]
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
    for (const script of scripts) await server.environments.client.transformRequest("/src/"+script)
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
      if (file.endsWith(".kt")) assert.equal(stats.mode,"incremental")
      await transform()
      return stats
    }
    await exercise({root,provider,cover,original,originalCover,views,update,server})
    assert.ok(!events.some(e=>e.type==="full-reload"))
  } finally {
    socket?.close()
    await server.close()
  }
}

test("Vite selects the right real shelf factories for member edits, including recovery and shared callers",t=>
  shelf(t,null,async ({root,provider,cover,original,originalCover,views,update})=>{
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
  }))

const formatters=`function both(s: string): string { return s.trim() }
export function heading(s: string): string { return both(s) + "H" }
export function caption(s: string): string { return both(s) + "C" }
`

test("a named TS re-export narrows real shelf HMR, including errors, undo and shared functions",t=>
  shelf(t,root=>{
    const src=file=>join(root,"src",file)
    writeFileSync(src("formatters.ts"),formatters)
    writeFileSync(src("publicLabels.ts"),'export {heading as pageHeading, caption as coverText} from "./formatters"\n')
    writeFileSync(src("HeaderTitle.kt"),`package shelf
import local.publicLabels.pageHeading
internal fun headerTitle(): String = pageHeading("私人阅读空间")
`)
    const cover=src("BookCover.kt")
    const body=readFileSync(cover,"utf8").replace("package shelf","package shelf\nimport local.publicLabels.coverText")
    assert.ok(body.includes("strong(title)"))
    writeFileSync(cover,body.replace("strong(title)","strong(coverText(title))"))
    return ["publicLabels.ts","formatters.ts"]
  },async ({root,update,views,server})=>{
    const provider=join(root,"src/formatters.ts")
    const title=join(root,".kjs/dev/kotlin_shelf/shelf/HeaderTitle.mjs")
    const stamp=()=>statSync(title,{bigint:true}).mtimeNs
    const before=stamp()
    const header=formatters.replace('"H"','"new header"')
    await update(provider,header,["ShelfHeader"])
    const response=await server.environments.client.transformRequest("/src/formatters.ts")
    assert.match(response.code,/new header/)
    await update(provider,formatters,["ShelfHeader"])
    await update(provider,formatters.replace('"C"','missingLabel(s)'),null)
    await update(provider,formatters.replace('"C"','"new cover"'),["BookCover"])
    await update(provider,formatters,["BookCover"])
    await update(provider,formatters.replace("s.trim()",'s + "shared"'),views)
    await update(provider,formatters,views)
    assert.equal(stamp(),before)
  }))
