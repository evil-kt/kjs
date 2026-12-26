// Measure the file watcher and Vite WebSocket as well as the resident compiler.
// No browser or DOM update is included in these measurements.
import assert from "node:assert/strict"
import {mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {setTimeout as pause} from "node:timers/promises"
import {createServer} from "vite"
import {kotlinJs} from "../tool/vite.mjs"
import {examples,fixture,text} from "../integration/coroutine-fixture.mjs"

const count=Number(process.argv[2]??12)
assert(Number.isSafeInteger(count) && count>0 && count<=100)
const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-async-hmr-")))
const warmup=3
let server,socket
try {
  // Keep sources outside the .kjs directories ignored by the Vite watcher.
  const modules=join(root,"node_modules/@evil-kt")
  mkdirSync(modules,{recursive:true})
  symlinkSync(join(import.meta.dirname,".."),join(modules,"kjs"),"dir")
  const app=fixture(root,"shelf",{},{platform:"browser",
    output:{type:"library"}})
  const source=i=>`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import local.catalog.fetchBook
@JsExport suspend fun title(): String = fetchBook(1.0).await().title + " ${i}"
`
  app.put("src/catalog.ts",text(join(examples,"async-books/src/catalog.ts")))
  app.put("src/Main.kt",source(0))
  app.put("src/Other.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
@JsExport fun extra(): String = "unchanged"`)
  app.put("entry.mjs",`import {title} from "./src/Main.kt"
if (import.meta.hot) import.meta.hot.accept("./src/Main.kt", m=>m.title())
export const result=title()`)
  server=await createServer({root,configFile:false,logLevel:"silent",plugins:[kotlinJs()],server:{host:"127.0.0.1",port:0}})
  await server.listen()
  const api=server.config.plugins.find(p=>p.name==="kjs:kotlin-js").api
  const adapter="/.kjs/dev/kotlin_shelf/Main.export.mjs"
  const transform=async()=>{
    for (const path of ["/entry.mjs",adapter,"/.kjs/dev/kotlin_shelf/Main.mjs"])
      await server.environments.client.transformRequest(path)
  }
  await transform()
  const events=[]
  socket=new WebSocket(server.resolvedUrls.local[0].replace("http:","ws:")+"?token="+server.config.webSocketToken,"vite-hmr")
  socket.addEventListener("message",e=>events.push({...JSON.parse(e.data),at:performance.now()}))
  async function update(from,types) {
    const limit=performance.now()+15000
    while(performance.now()<limit) {
      const found=events.slice(from).find(e=>types.includes(e.type))
      if (found) return found
      await pause(5)
    }
    throw Error("Missing Vite update "+JSON.stringify(events.slice(-4)))
  }
  await update(0,["connected"])
  const samples=[]
  const types=".kjs/dev/kotlin_shelf/Main.export.d.mts", before=app.read(types)
  for(let i=1;i<=count+warmup;i++) {
    const start=performance.now(),idx=events.length
    app.put("src/Main.kt",source(i))
    const event=await update(idx,["update","error","full-reload"])
    assert.equal(event.type,"update",JSON.stringify(event))
    assert.deepEqual(event.updates.map(u=>u.acceptedPath),[adapter])
    const stats=await api.lastBuildStats()
    assert.deepEqual(stats.files,["Main.kt"])
    assert.equal(stats.fir,"resident")
    assert.equal(stats.backend,"resident")
    assert.equal(app.read(types),before)
    if (i>warmup) samples.push({frontend:stats.front,link:stats.link,build:stats.total,websocket:event.at-start})
    await transform()
    await pause(95)
  }
  console.log(count+" warm edits (ms)")
  console.table(Object.fromEntries(Object.keys(samples[0]).map(key=>{
    const times=samples.map(row=>row[key]).sort((a,b)=>a-b)
    const median=(times[Math.floor((count-1)/2)]+times[Math.floor(count/2)])/2
    return [key,{min:+times[0].toFixed(1),median:+median.toFixed(1),max:+times.at(-1).toFixed(1)}]
  })))
} finally {
  socket?.close()
  await server?.close()
  rmSync(root,{recursive:true,force:true})
}
