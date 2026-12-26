import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setTimeout as pause } from "node:timers/promises"
import test from "node:test"
import { createServer } from "vite"
import { compileProject } from "../tool/compile.mjs"
import { kotlinJs } from "../tool/vite.mjs"

function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-multi-watch-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(file,value)=>{
    const path=join(root,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof value==="string"?value:JSON.stringify(value))
  }
  put("package.json",{name:"demo",type:"module"})
  put("base.json",{platform:"browser",compilerOptions:{sourceMap:false}})
  const core={name:"core",platform:"kotlin",include:["core/**/*.kt"],output:{type:"klib"}}
  const app={name:"app",extends:"base.json",include:["app/**/*.kt"],dependsOn:["core"]}
  const other={name:"other",extends:"base.json",include:["other/**/*.kt"],compilerOptions:{sourceMap:false}}
  const save=()=>put("kotlin.json",[app,other,core])
  save()
  put("core/Shared.kt","package data\nfun shared():Int=1")
  put("app/App.kt","fun result():Int=data.shared()")
  put("other/Other.kt","fun other():Int { return 11 }")
  return {root,core,app,other,save,put}
}

test("only changed environments and consumers of changed KLIBs miss the CLI cache",async t=>{
  const {root,core,app,other,save,put}=fixture(t)
  const build=async()=>Object.fromEntries((await compileProject(root,{all:true})).results.map(r=>[r.name,r.changed]))
  assert.deepEqual(await build(),{app:true,core:true,other:true})
  const warm={app:false,core:false,other:false}
  assert.deepEqual(await build(),warm)
  other.compilerOptions.optIn=["kotlin.ExperimentalUnsignedTypes"]
  save()
  assert.deepEqual(await build(),{...warm,other:true})
  put("base.json",{platform:"browser",compilerOptions:{sourceMap:true}})
  assert.deepEqual(await build(),{...warm,app:true})
  core.output.name="shared"
  save()
  assert.deepEqual(await build(),{...warm,core:true,app:true})
  put("kotlin.json",JSON.stringify([other,core,app],null,2))
  assert.deepEqual(await build(),warm)
})

test("Vite keeps an independent resident compiler across invalid config, undo and upstream edits",async t=>{
  const {root,core,save,put}=fixture(t)
  const plugin=kotlinJs()
  const server=await createServer({root,configFile:false,plugins:[plugin],logLevel:"silent",server:{port:0,host:"127.0.0.1"}})
  try {
    await server.listen()
    const resolve=()=>server.environments.client.pluginContainer.resolveId("virtual:kotlin/other")
    assert.ok(await resolve())
    const path=name=>join(root,".kjs/modules",name,"dev/key")
    const stamp=name=>statSync(path(name),{bigint:true}).mtimeNs
    const unchanged=stamp("other"), initial=stamp("app")
    const send=server.ws.send.bind(server.ws), events=[]
    server.ws.send=(event,...args)=>{events.push(event);return send(event,...args)}
    const wait=async test=>{
      for(let i=0;i<1000;i++) { if(test())return; await pause(60) }
      assert.fail(JSON.stringify(events.slice(-3)))
    }
    put("kotlin.json","{")
    await wait(()=>events.some(e=>e.type==="error"))
    save()
    await wait(()=>events.some(e=>e.type==="full-reload"))
    assert.equal(stamp("app"),initial)
    assert.equal(stamp("other"),unchanged)
    events.length=0
    core.output.name="shared"
    save()
    await wait(()=>events.some(e=>e.type==="full-reload"))
    assert.notEqual(stamp("app"),initial)
    assert.equal(stamp("other"),unchanged)
    assert.ok(await resolve())
    assert.equal(stamp("other"),unchanged)
    assert.ok(!events.some(e=>e.type==="error"))
    const impl=join(root,".kjs/modules/other/dev/kotlin_other/Other.mjs")
    const text=readFileSync(impl,"utf8")
    put("other/Other.kt","fun other():Int { return 29 }")
    await wait(()=>readFileSync(impl,"utf8")!==text)
    const stats=await plugin.api.lastBuildStats("other")
    assert.equal(stats.mode,"incremental")
    assert.equal(stats.backend,"resident")
    assert.deepEqual(stats.files,["Other.kt"])
  } finally {await server.close()}
})
