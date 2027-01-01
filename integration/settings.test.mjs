import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import test from "node:test"
import { resolveJava } from "../lib/toolchain.js"
import { openIdeaProject } from "../tool/idea.mjs"
import { initialize } from "../tool/init.mjs"

test("CLI and IDEA import the same resolved settings and diagnose the same configuration paths",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-settings-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  function write(name,value) {
    const file=join(root,name)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof value==="string"?value:JSON.stringify(value))
  }
  write("package.json",{name:"app"})
  write("src/Book.kt","class Book")
  const run=cmd=>execFileSync(process.execPath,[resolve(import.meta.dirname,"../bin/kjs.mjs"),cmd],
    {cwd:root,encoding:"utf8",stdio:"pipe"})
  const compare=async()=>{
    const [cli]=JSON.parse(run("env"))
    let model
    const service=await openIdeaProject(root,event=>{if(event.event==="model")model=event})
    try {
      assert.ok(model)
      for(const [key,value] of Object.entries(JSON.parse(JSON.stringify(model.environment)))) assert.deepEqual(cli[key],value,key)
      return cli
    } finally {await service.close()}
  }
  assert.ok(initialize(root))
  const fresh=await compare()
  assert.deepEqual(fresh.platforms,["kotlin","es"])
  assert.equal(fresh.options.generateDts,true)
  assert.equal(fresh.kind,"library")
  assert.equal(fresh.runtime,"auto")
  assert.match(run("--help"),/Omitted platform/)
  const pinned = join(root,"config","local JDK")
  mkdirSync(join(pinned,"bin"),{recursive:true})
  symlinkSync(await resolveJava(),join(pinned,"bin","java"))
  write("config/base.json",{java:"./local JDK",platform:"browser",output:{dir:"../out"},compilerOptions:{sourceMap:true,optIn:["A"]}})
  write("config/other.json",{compilerOptions:{optIn:["B"]},typescript:{config:"./tsconfig.json"}})
  write("config/tsconfig.json",{compilerOptions:{strict:true},include:["../src"]})
  write("kotlin.json",[{name:"app",include:["src/**"],extends:["config/base.json","config/other.json"],
    compilerOptions:{optIn:[]},output:{name:"shelf"}}])
  const inherited=await compare()
  assert.equal(inherited.java,pinned)
  assert.equal(inherited.module,"shelf")
  assert.equal(inherited.output,join(root,"out"))
  assert.equal(inherited.typescript.config,join(root,"config/tsconfig.json"))
  assert.equal(inherited.options.sourceMap,true)
  assert.deepEqual(inherited.options.optIn,[])
  write("kotlin.json",{platform:"kotlin",java:"./missing-java"})
  assert.equal(JSON.parse(run("env"))[0].java,join(root,"missing-java"))
  assert.throws(()=>run("setup"),/configured Java.*missing-java/)
  await assert.rejects(openIdeaProject(root,()=>{}),/configured Java.*missing-java/)
  for(const [field,expected] of [[{runtime:"invalid"},/runtime/],[{compilerPlugin:[]},/kotlin.json\/0.*compilerPlugin/],
    [{output:{stdlib:"inline"}},/output.stdlib has been removed/],[{include:[]},/include/]]) {
    write("kotlin.json",[{name:"app",include:["src/**"],...field}])
    assert.throws(()=>run("env"),expected)
    await assert.rejects(openIdeaProject(root,()=>{}),expected)
  }
})

test("IDE and CLI keep the same trust boundary before and after legacy migration",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-selection-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const pkg=join(root,"node_modules/labels")
  mkdirSync(pkg,{recursive:true})
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"demo",dependencies:{labels:"*"},kjs:{module:"legacy"}}))
  writeFileSync(join(pkg,"package.json"),JSON.stringify({name:"labels",version:"1.0.0",kjs:{format:1,plugins:["./main.mjs"]}}))
  writeFileSync(join(pkg,"main.mjs"),"throw Error('must never load this module')")
  mkdirSync(join(root,"src"))
  writeFileSync(join(root,"src/Book.kt"),"class Book")
  const config=options=>writeFileSync(join(root,"kotlin.json"),JSON.stringify({platform:"browser",...options}))
  const cli=(cmd="check")=>execFileSync(process.execPath,[resolve(import.meta.dirname,"../bin/kjs.mjs"),cmd],
    {cwd:root,stdio:"pipe",encoding:"utf8"})
  const reject=async pattern=>{
    assert.throws(()=>cli(),pattern)
    await assert.rejects(openIdeaProject(root,()=>{}),pattern)
  }
  await reject(/labels.*plugins.*kjs.trustedPlugins/)
  initialize(root)
  await reject(/labels.*plugins.*kotlin.json trustedPlugins/)
  config({compilerPlugins:[]})
  await reject(/labels.*compilerPlugins.*plugins/)
  config({plugins:[],compilerPlugins:[],trustedPlugins:[]})
  cli()
  let model
  const service=await openIdeaProject(root,event=>{if(event.event==="model")model=event})
  try {
    const [env]=JSON.parse(cli("env"))
    assert.equal(env.projection,false)
    assert.deepEqual(env.selection,model.environment.selection)
    assert.deepEqual(model.environment.selection.plugins,[])
    assert.equal(model.socket,undefined)
  } finally { await service.close() }
})
