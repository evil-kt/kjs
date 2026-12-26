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
