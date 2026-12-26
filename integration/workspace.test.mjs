import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { stageConsumer } from "../scripts/klib.mjs"

test("a real npm workspace and its hoisted ESM libraries share one managed runtime",t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-workspace-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const app=join(root,"apps/web")
  stageConsumer(app)
  const read=path=>readFileSync(path,"utf8")
  const write=(path,json)=>writeFileSync(path,JSON.stringify(json))
  write(join(root,"package.json"),{name:"test-workspace",private:true,workspaces:["apps/*"]})
  const pkg=join(app,"package.json")
  execFileSync("npm",["install","--ignore-scripts","--no-audit","--no-fund"],{cwd:root})
  const installed=join(root,"node_modules")
  const records=join(installed,"@kjs-example/records")
  assert.ok(existsSync(join(records,"dist/records.mjs")))
  assert.ok(!existsSync(join(app,"node_modules/@kjs-example/lookup")))
  const manifests=[pkg,join(root,"package.json"),join(root,"package-lock.json")].map(path=>[path,read(path)])
  const run=(...args)=>execFileSync(process.execPath,args,{cwd:app,encoding:"utf8",stdio:"pipe"})
  const setup=()=>run(join(installed,"@evil-kt/kjs/bin/kjs.mjs"),"setup","--offline")
  setup()
  const link=join(installed,"@evil-kt/stdlib")
  const local=join(app,"node_modules/@evil-kt/stdlib")
  const verify=()=>{
    assert.equal(realpathSync(link),realpathSync(local))
    assert.equal(run("--input-type=module","-e",`
      import {Pair} from "@evil-kt/stdlib"
      import {entry} from "@kjs-example/records"
      import {isEntry} from "@kjs-example/lookup"
      const pair=entry("Ada",4)
      console.log(pair instanceof Pair,isEntry(pair),isEntry(new Pair("Ada",4)))
    `).trim(),"true true true")
  }
  verify()
  writeFileSync(join(app,"entry.mjs"),`
    import {Pair} from "@evil-kt/stdlib"
    import {entry} from "@kjs-example/records"
    import {isEntry} from "@kjs-example/lookup"
    const pair=entry("Ada",4)
    export const shared=pair instanceof Pair && isEntry(pair) && isEntry(new Pair("TS",5))
  `)
  run("--input-type=module","-e",`
    import assert from "node:assert/strict"
    import {build} from "vite"
    import {realpathSync} from "node:fs"
    const result=await build({configFile:false,logLevel:"error",build:{lib:{entry:"entry.mjs",formats:["es"],fileName:()=>"entry.mjs"}}})
    const modules=[result].flat().flatMap(build=>build.output).flatMap(chunk=>chunk.moduleIds ?? [])
    const runtimes=modules.filter(id=>id.endsWith("/dist/stdlib.mjs"))
    assert.deepEqual(runtimes,[realpathSync("node_modules/@evil-kt/stdlib/dist/stdlib.mjs")])
    assert.ok((await import("./dist/entry.mjs")).shared)
  `)
  unlinkSync(link)
  unlinkSync(local)
  setup()
  verify()
  const shadow=join(records,"dist/node_modules/@evil-kt/stdlib")
  mkdirSync(shadow,{recursive:true})
  const shadowPkg=join(shadow,"package.json")
  write(shadowPkg,{name:"@evil-kt/stdlib",version:"1.0.0"})
  assert.throws(setup,error=>/records@1\.0\.0.*dist.*stdlib@.*1\.0\.0.*dist\/node_modules/.test(error.stderr))
  assert.equal(JSON.parse(read(shadowPkg)).version,"1.0.0")
  rmSync(shadow,{recursive:true})
  unlinkSync(link)
  const other=join(root,"custom")
  mkdirSync(other)
  write(join(other,"package.json"),{name:"@evil-kt/stdlib",version:"2.0.0"})
  symlinkSync(other,link,"dir")
  assert.throws(setup,/Shared runtime conflict.*2\.0\.0/)
  assert.equal(realpathSync(link),other)
  for(const [path,before] of manifests) assert.equal(read(path),before)
})

const managers=(process.env.KJS_TEST_WORKSPACES ?? "").split(",").filter(Boolean)
if (managers.length) test("isolated stores and linked workspace sources share a runtime",async t=>{
  const {extract}=await import("tar")
  const {build}=await import("vite")
  const dir=realpathSync(mkdtempSync(join(tmpdir(),"kjs-linked-")))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const {vendor}=stageConsumer(join(dir,"staged"))
  const cli=join(import.meta.dirname,"../bin/kjs.mjs")
  for (const id of managers) await t.test(id,async()=>{
    assert.ok(["pnpm","bun"].includes(id))
    const root=join(dir,id),app=join(root,"apps/web"),records=join(root,"packages/records")
    for(const path of [app,records]) mkdirSync(path,{recursive:true})
    const put=(name,data)=>writeFileSync(join(root,name),typeof data==="string"?data:JSON.stringify(data))
    put("package.json",{name:"suite",private:true,workspaces:["apps/*","packages/*"]})
    if(id==="pnpm") put("pnpm-workspace.yaml","packages:\n  - apps/*\n  - packages/*\n")
    await extract({file:join(vendor,"kjs-example-records-1.0.0.tgz"),cwd:records,strip:1})
    put("apps/web/package.json",{name:"web",type:"module",dependencies:{
      "@kjs-example/records":"workspace:*","@kjs-example/lookup":"file:../../../staged/vendor/kjs-example-lookup-1.0.0.tgz"}})
    put("apps/web/kotlin.json",{platform:"kotlin"})
    const install=id==="pnpm"?["--offline","--config.auto-install-peers=false","--config.node-linker=isolated"]:["--linker","isolated"]
    execFileSync(id,["install","--ignore-scripts",...install],{cwd:root,env:{...process.env,
      npm_config_registry:"http://127.0.0.1:1/",BUN_INSTALL_CACHE_DIR:join(dir,"bun-cache"),CI:"true"}})
    const lock=join(root,id==="pnpm"?"pnpm-lock.yaml":"bun.lock")
    const before=readFileSync(lock)
    const kjs=(...args)=>execFileSync(process.execPath,[cli,...args],{cwd:app,encoding:"utf8"})
    const model=JSON.parse(kjs("env"))[0]
    assert.equal(model.packageManager,id)
    assert.ok(model.inputs.includes(lock))
    assert.equal(model.packages.length,2)
    assert.equal(model.packages.find(p=>p.name.endsWith("/records")).manifest,join(records,"package.json"))
    const setup=()=>kjs("setup","--offline")
    setup()
    const link=join(root,"node_modules/@evil-kt/stdlib")
    assert.equal(realpathSync(link),realpathSync(join(app,"node_modules/@evil-kt/stdlib")))
    unlinkSync(link)
    setup()
    assert.deepEqual(readFileSync(lock),before)
    assert.ok(!existsSync(join(records,"node_modules/@evil-kt/stdlib")))
    put("apps/web/entry.mjs",`import {Pair} from "@evil-kt/stdlib"
      import {entry} from "@kjs-example/records"
      import {isEntry} from "@kjs-example/lookup"
      const pair=entry("Ada",4)
      if (!(pair instanceof Pair && isEntry(pair))) throw Error("split Pair runtime")
      export const shared=true`)
    execFileSync(process.execPath,["entry.mjs"],{cwd:app})
    const bundle=await build({root:app,configFile:false,logLevel:"error",
      build:{lib:{entry:join(app,"entry.mjs"),formats:["es"],fileName:()=>"entry.mjs"}}})
    const modules=[bundle].flat().flatMap(b=>b.output).flatMap(c=>c.moduleIds ?? [])
    assert.deepEqual(modules.filter(p=>p.endsWith("/dist/stdlib.mjs")),[realpathSync(join(link,"dist/stdlib.mjs"))])
    execFileSync(process.execPath,["dist/entry.mjs"],{cwd:app})
  })
})
