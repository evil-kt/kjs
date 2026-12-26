import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from "node:fs"
import { dirname,join } from "node:path"
import { tmpdir } from "node:os"
import { setTimeout as pause } from "node:timers/promises"
import { createServer } from "vite"
import { developmentSession } from "../tool/index.mjs"
import { kotlinJs } from "../tool/vite.mjs"

test("the resident TS worker pins a working generation while FIR changes declarations, config and locks",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs resident snapshots-")))
  const put=(name,value)=>{
    const path=join(root,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof value==="string"?value:JSON.stringify(value))
    return path
  }
  const read=path=>readFileSync(path,"utf8")
  put("package.json",{name:"live",type:"module"})
  const lock=put("package-lock.json",{lockfileVersion:3,version:"1.0.0"})
  const settings=put("base.json",{compilerOptions:{strict:true}})
  put("tsconfig.json",{extends:"./base.json",include:["src/**/*.ts"]})
  put("kotlin.json",{name:"books",platform:"browser"})
  const original="export interface Book { title:string }"
  const dep=put("external/books.d.ts",original)
  const api=`import type { Book } from "../external/books.js"
export function current(): Book { return { title:"one", label:"ok" } as Book }
export function ambient(): string | null { return null }
`
  put("src/api.ts",api)
  const code=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package main
import local.api.current
import local.api.ambient
@JsExport fun title():String = current().title
fun maybe():String? = ambient()
`
  put("src/Main.kt",code)
  const session=developmentSession(root)
  t.after(async()=>{await session.close();rmSync(root,{recursive:true,force:true})})
  const first=await session.build()
  assert.equal(first.stats.mode,"cold")
  assert.equal(first.stats.snapshots.reused,0)
  assert.ok(first.stats.snapshots.created>5)
  assert.ok([dep,settings,lock].every(path=>first.typeInputs.includes(path)))
  const js=join(root,".kjs/dev/kotlin_books/main/Main.mjs")
  const good=read(js)
  // A Kotlin-only edit uses the retained session. The message sent to Vite
  // must carry the projected path even without the terminal's source frame.
  const edit=code.replace("= current().title","{ val book = current(); val name: Double = book.title; return name.toString() }")
  put("src/Main.kt",edit)
  await assert.rejects(session.build(),error=>{
    assert.match(error.location?.message ?? "",/Double.*String.*book\.title/)
    assert.equal(error.location.line,5)
    return true
  })
  assert.equal(read(js),good)
  put("src/Main.kt",edit.replace("name: Double","name: String"))
  assert.equal((await session.build()).stats.fir,"resident")
  put("src/Main.kt",code)
  await session.build()
  assert.equal(read(js),good)
  // Only the imported declaration changes. Its path is outside src and
  // neither the caller nor its emitted import declaration has changed.
  put("external/books.d.ts",original.replace("title","label"))
  await assert.rejects(session.build(),/unresolved reference 'title'/i)
  assert.equal(read(js),good)
  put("external/books.d.ts",original)
  assert.equal((await session.build()).changed,false)
  put("external/books.d.ts",original.replace("title","label"))
  const edited=code.replace("current().title","current().label")
  put("src/Main.kt",edited)
  const second=await session.build()
  assert.equal(second.stats.mode,"cold")
  assert.ok(second.stats.snapshots.reused>=first.stats.snapshots.created-2,JSON.stringify(second.stats))
  assert.ok(second.stats.snapshots.created>=1)
  assert.match(read(js),/\.label\b/)
  // An implementation-only TS edit does not force a Kotlin generation.
  put("src/api.ts",api.replace('"ok"','"body"'))
  assert.equal((await session.build()).changed,false)
  put("package-lock.json",{lockfileVersion:3,version:"2.0.0"})
  const locked=await session.build()
  assert.equal(locked.stats.mode,"cold")
  assert.equal(locked.stats.snapshots.created,1)
  assert.ok(locked.stats.snapshots.reused>=5)
  put("base.json",{compilerOptions:{strict:true,strictNullChecks:false}})
  put("src/Main.kt",edited.replace("maybe():String?","maybe():String"))
  const changed=await session.build()
  assert.equal(changed.stats.mode,"cold")
  assert.ok(changed.stats.snapshots.reused>=5)
  put("base.json",{compilerOptions:{strict:true}})
  await assert.rejects(session.build(),/mismatch.*String\?/i)
})

test("Vite tracks a type-only input outside the source roots and restores its last good output",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs type watcher-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,"src"))
  mkdirSync(join(root,"schema"))
  const app=join(root,"src/Main.kt")
  const schema=join(root,"schema/profile.d.ts")
  const declaration="export interface Profile { address:{ postal:{ code:string } } }"
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"sample",type:"module"}))
  writeFileSync(join(root,"kotlin.json"),JSON.stringify({name:"sample",platform:"browser"}))
  writeFileSync(schema,declaration.replace("code:string","code:"))
  writeFileSync(join(root,"src/api.ts"),`import type {Profile} from "../schema/profile.js"
export function fetchUser():Profile { return {address:{postal:{code:"ok"}}} as unknown as Profile }`)
  writeFileSync(app,`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package sample
import local.api.fetchUser
@JsExport fun read(): String {
    val user = fetchUser()
    val result: String = user.address.postal.code
    return result
}`)
  const plugin=kotlinJs()
  const server=await createServer({root,plugins:[plugin],configFile:false,logLevel:"silent",
    server:{host:"127.0.0.1",port:0}})
  let socket
  try {
    await server.listen()
    await assert.rejects(plugin.api.lastBuildStats(),/TS1110|Type expected/i)
    const leaf=join(root,".kjs/dev/kotlin_sample/sample/Main.mjs")
    const url=server.resolvedUrls.local[0].replace("http:","ws:")+"?token="+server.config.webSocketToken
    socket=new WebSocket(url,"vite-hmr")
    const events=[]
    socket.addEventListener("message",e=>events.push(JSON.parse(e.data)))
    const wait=async (predicate,from=0)=>{
      for(let i=0;i<1000;i++) {
        const event=events.slice(from).find(predicate)
        if(event) return event
        await pause(40)
      }
      assert.fail(JSON.stringify(events.slice(-3)))
    }
    await wait(e=>e.type==="connected")
    // Even if the first compilation failed, fixing only an external
    // declaration must wake the Vite plugin without a .kt edit.
    const start=events.length
    writeFileSync(schema,declaration.replace("code:string","code:number"))
    await wait(e=>e.type==="error" && e.err.message.includes("user.address.postal.code"),start)
    writeFileSync(schema,declaration)
    await wait(e=>e.type==="full-reload")
    const before=readFileSync(leaf,"utf8")
    const from=events.length
    writeFileSync(schema,declaration.replace("code:string","code:number"))
    const {err}=await wait(e=>e.type==="error",from)
    assert.equal(err.loc.file,app)
    assert.equal(err.loc.line,6)
    assert.match(err.message,/String.*Double.*user\.address\.postal\.code/)
    assert.equal(readFileSync(leaf,"utf8"),before)
    writeFileSync(schema,declaration)
    await wait(e=>e.type==="custom" && e.event==="kjs:recovered",from)
    assert.equal(readFileSync(leaf,"utf8"),before)
  } finally {socket?.close();await server.close()}
})
