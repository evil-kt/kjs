import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import test from "node:test"
import { consumer } from "./preview/consumer.mjs"
import { setTimeout as pause } from "node:timers/promises"

test("kjs vite reloads config and local imports independently of the browser compiler",async t=>{
  const candidate=process.env.KJS_TEST_CLI_ARCHIVE && consumer(t,{dependencies:{typescript:"6.0.3",vite:"8.4.4",vue:"3.5.44"}})
  const root=candidate?.root ?? mkdtempSync(join(tmpdir(),"kjs-config-"))
  if (!candidate) t.after(()=>rmSync(root,{recursive:true,force:true}))
  function put(file,value) {
    const path=join(root,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof value==="string"?value:JSON.stringify(value))
  }
  if (candidate) candidate.install()
  else put("package.json",{name:"test-app",type:"module"})
  put("kotlin.json",[{name:"app",platform:"browser",include:["src/**/*.kt"]},
    {name:"vite",platform:"node",include:["vite.config.kt","config/**/*.kt"]}])
  put("index.html",'<script type="module" src="/src/main.ts"></script>')
  put("src/App.kt",'fun message()="alpha"')
  put("src/main.ts",'import {message} from "./App.kt";import {text} from "./shared";console.log(message(),text())')
  put("src/shared.ts",'export function text():string{return "original"}')
  put("config/Settings.kt",'fun prefix()="prefix"')
  put("settings.ts",'import {suffix} from "./config/detail";export function label():string {return suffix()}')
  put("config/detail.ts",'export function suffix():string {return "one"}')
  const config=`import local.settings.label
fun config(): dynamic {
    val value = js("({server:{headers:{}}})")
    value.server.headers["X-Kjs"] = prefix() + "-" + label()
    return value
}
`
  put("vite.config.kt",config)
  const probe=createServer()
  probe.listen(0,"127.0.0.1")
  await once(probe,"listening")
  const port=String(probe.address().port)
  await new Promise(resolve=>probe.close(resolve))
  const proc=spawn(process.execPath,[candidate?.path("node_modules/.bin/kjs") ?? resolve(import.meta.dirname,"../bin/kjs.mjs"),"vite","dev","--port",port],
    {cwd:root,stdio:["ignore","pipe","pipe"]})
  let log=""
  for (const stream of [proc.stdout,proc.stderr]) stream.on("data",b=>{log+=b})
  const wait=async condition=>{
    for(let i=0;i<600 && proc.exitCode===null;i++) {
      if (await condition()) return
      await pause(100)
    }
    assert.fail(log.slice(-3500))
  }
  const header=async()=>{
    try {
      const response=await fetch("http://127.0.0.1:"+port+"/",{signal:AbortSignal.timeout(1500)})
      await response.text()
      return response.headers.get("x-kjs")
    } catch {return null}
  }
  try {
    await wait(async()=>await header()==="prefix-one")
    put("config/detail.ts",'export function suffix():string {return "two"}')
    await wait(async()=>await header()==="prefix-two")
    put("config/Settings.kt",'fun prefix()="new"')
    await wait(async()=>await header()==="new-two")
    put("vite.config.kt",config.replace("prefix()","missing()"))
    await wait(()=>/vite.config.kt:\d+:\d+.*missing/.test(log))
    assert.equal(await header(),"new-two")
    put("vite.config.kt",config.replace('"-"','"_"'))
    await wait(async()=>await header()==="new_two")
    const previous=log
    const script=async()=>fetch("http://127.0.0.1:"+port+"/src/shared.ts").then(res=>res.text())
    assert.match(await script(),/original/)
    put("src/shared.ts",'export function text():string{return "updated"}')
    await wait(async()=> (await script()).includes("updated"))
    put("src/App.kt",'fun message()="omega"')
    await wait(()=>/incremental|FIR reuse|resident|patch/.test(log.slice(previous.length)))
    assert.doesNotMatch(log.slice(previous.length),/Reloading vite.config.kt/)
    assert.equal(log.match(/incremental JVM ready/g)?.length,1,log)
  } finally {
    if (proc.exitCode===null && !proc.signalCode) {
      const closed=once(proc,"exit")
      proc.kill("SIGTERM")
      await closed
    }
  }
})
