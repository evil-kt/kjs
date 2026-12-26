import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from "node:fs"
import { dirname,join } from "node:path"
import { tmpdir } from "node:os"
import { setTimeout as pause } from "node:timers/promises"
import { createServer } from "vite"
import { kotlinJs } from "../tool/vite.mjs"
import { openIdeaProject } from "../tool/idea.mjs"
import { compileProject } from "../tool/compile.mjs"

test("npm declarations, inherited config and lock updates reach the CLI, Vite and IDE model",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-watch-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(name,obj)=>{
    const file=join(root,name)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof obj==="string"?obj:JSON.stringify(obj))
    return file
  }
  put("package.json",{name:"app",type:"module",dependencies:{example:"1"}})
  const base=put("base.json",{platform:"./host.json"})
  const host=put("host.json",{name:"host",extends:"browser"})
  put("kotlin.json",{extends:"base.json"})
  const tsconfig=put("tsconfig.json",{extends:"./ts-base.json",include:["src"]})
  const tsBase=put("ts-base.json",{compilerOptions:{strict:true}})
  const manifest=put("node_modules/example/package.json",{name:"example",version:"1.0.0",types:"index.d.ts"})
  const good="export interface Book {title:string}"
  const types=put("node_modules/example/index.d.ts",good)
  put("src/api.ts",'import type {Book} from "example"; export function current():Book {return {} as Book}')
  put("src/Main.kt","import local.api.current\nfun title():String=current().title")
  await compileProject(root)
  let model
  const service=await openIdeaProject(root,event=>{if(event.event==="model")model=event})
  await service.close()
  for(const file of [types,manifest,host,base,tsconfig,tsBase,join(root,"deno.lock")])
    assert.ok(model.watch.includes(file),file)
  assert.ok(!model.watch.some(f=>f.startsWith(join(root,".kjs"))))
  let loads=0
  const server=await createServer({root,configFile:false,logLevel:"silent",server:{host:"127.0.0.1",port:0},
    plugins:[kotlinJs(),{name:"watch-probe",configureServer(){loads++}}]})
  try {
    await server.listen()
    const events=[]
    const send=server.ws.send.bind(server.ws)
    server.ws.send=(message,...args)=>{events.push(message);return send(message,...args)}
    const wait=async test=>{
      for(let i=0;i<500;i++) {if(test()) return;await pause(80)}
      assert.fail("loads="+loads+" "+JSON.stringify(events.slice(-3)))
    }
    rmSync(types)
    await wait(()=>events.some(e=>e.type==="error" && e.err.message.includes("example")))
    writeFileSync(types,good)
    await wait(()=>events.some(e=>e.event==="kjs:recovered"))
    events.length=0
    writeFileSync(base,"{")
    await wait(()=>events.some(e=>e.type==="error" && e.err.message.includes("base.json")))
    writeFileSync(base,JSON.stringify({platform:"./host.json"}))
    await wait(()=>events.some(e=>e.type==="full-reload"))
    await pause(600)
    events.length=0
    put(".kjs/ts/app/generated.d.ts","export {}")
    await pause(700)
    assert.equal(events.filter(e=>e.type==="full-reload").length,0)
    put("deno.lock",{version:"5"})
    await wait(()=>events.some(e=>e.type==="full-reload"))
    assert.equal(loads,1)
    assert.equal(readFileSync(types,"utf8"),good)
  } finally {await server.close()}
})
