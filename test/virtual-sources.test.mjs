import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { importSources, sources } from "../tool/project.mjs"
import { mapVirtualError, materializeVirtualSources, virtualChange, virtualPath, virtualSources } from "../tool/virtual-sources.mjs"
import { viteDiagnostic } from "../tool/diagnostics.mjs"

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"kjs virtual ")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const src = join(root,"src")
  mkdirSync(src)
  const plugin = join(root,"plugin.cjs")
  writeFileSync(plugin, 'module.exports.default = {name:"cards",virtualKotlin:{version:1,extensions:[".card"],'+
    'compile({relativePath,text}) { if (!text.startsWith("#")) return; '+
    'const code = text.slice(text.indexOf("\\n")+1); return {file:relativePath.split("/").pop().replace(".card",".kt"),'+
    'kotlin:"package cards\\n"+code, mappings:[{generated:14, original:text.indexOf("\\n")+1,length:code.length}]}}}}')
  const project = {root,src,roots:[src],cache:join(root,".kjs"),name:"test",include:["src/**/*.kt"],
    exclude:["src/skip/**"],config:{},npm:{},manifestData:{dependencies:{demo:"1"}},
    tools:{packages:[{name:"cards",plugins:[plugin]}]}}
  const file = join(src,"Book.card")
  writeFileSync(file,"# Heading 📚\r\nimport npm.demo.title\r\nfun render() = title()")
  return {project,file,src}
}

test("a source-only host contributes Kotlin imports without writes or a prior build", t=>{
  const {project:p,src,file} = fixture(t)
  assert.deepEqual(sources(p,{allowEmpty:true}).kotlin,[])
  assert.equal(p.virtualSources,undefined)
  const [unit] = importSources(p).kotlin
  assert.equal(p.virtualSources.get(unit).host,file)
  assert.equal(virtualPath(p,"Book.kt"),unit)
  assert.equal(virtualPath(p,"sub/../Book.kt"),undefined)
  assert.deepEqual(p.imports.entries.map(m=>m.module),["demo"])
  assert.ok(!existsSync(p.cache))
  materializeVirtualSources(p)
  const stamp = statSync(unit,{bigint:true}).mtimeNs
  assert.equal(readFileSync(unit,"utf8"),"package cards\nimport npm.demo.title\nfun render() = title()")
  writeFileSync(file,"# Markup only\nimport npm.demo.title\nfun render() = title()")
  assert.equal(virtualChange(p,file),false)
  assert.deepEqual(importSources(p).kotlin,[unit])
  materializeVirtualSources(p)
  assert.equal(statSync(unit,{bigint:true}).mtimeNs,stamp)
  writeFileSync(file,"# Header\nfun render() = 42")
  assert.equal(virtualChange(p,file),true)
  assert.deepEqual(importSources(p).kotlin,[unit])
  assert.deepEqual(p.imports.entries,[])
  materializeVirtualSources(p)
  assert.match(readFileSync(unit,"utf8"),/42$/)
  assert.deepEqual(readdirSync(src),["Book.card"])
  renameSync(file,join(src,"Other.card"))
  assert.equal(virtualChange(p,file),true)
  assert.equal(virtualChange(p,join(src,"Other.card")),true)
  assert.notEqual(importSources(p).kotlin[0],unit)
  assert.equal(virtualPath(p,"Book.kt"),undefined)
  unlinkSync(join(src,"Other.card"))
  assert.throws(()=>importSources(p),/No Kotlin sources/)
})

test("the editor and compiler can project the same host without leaking draft imports", t=>{
  const {project:p,file} = fixture(t)
  const plugin = join(p.root,"editor.cjs")
  writeFileSync(plugin, `module.exports.default = {
    name:"card-editor", embeddedKotlin:{version:1,extensions:[".card"],
      project({text}) {
        return {imports:["import npm.demo.editor"],regions:[{start:text.indexOf("fun"),end:text.length}]}
      }
    }
  }`)
  p.tools.packages[0].plugins.push(plugin)
  const [unit] = importSources(p).kotlin
  assert.deepEqual(p.imports.entries[0].exports,["title"])
  const additions = new Map([[file,"import npm.demo.unsaved"]])
  const editor = importSources(p,{idea:true,allowEmpty:true,embeddedKotlin:true,additions})
  assert.deepEqual(editor.kotlin,[])
  assert.deepEqual(p.imports.entries[0].exports,["editor","unsaved"])
  assert.deepEqual(p.imports.embedded.documents.map(d=>d.file),[file])
  assert.deepEqual(importSources(p).kotlin,[unit])
  assert.deepEqual(p.imports.entries[0].exports,["title"])
  assert.ok(!existsSync(p.cache))
})

test("native and virtual Kotlin respect exclusions, provider opt-out and editor isolation", t=>{
  const {project:p,src,file} = fixture(t)
  const regular = join(src,"Plain.kt")
  writeFileSync(regular,"val regular = 1")
  mkdirSync(join(src,"skip"))
  writeFileSync(join(src,"skip/Book.card"),"# Header\nignored")
  writeFileSync(join(src,"Plain.card"),"plain")
  assert.equal(importSources(p).kotlin.length,2)
  assert.equal(virtualChange(p,join(src,"Plain.card")),false)
  assert.equal(virtualChange(p,join(src,"skip/Book.card")),false)
  writeFileSync(file,"plain")
  assert.deepEqual(importSources(p).kotlin,[regular])
  assert.deepEqual(importSources(p,{idea:true}).kotlin,[regular])
  assert.ok(!existsSync(p.cache))
})

test("map CLI and resident compiler diagnostics back to the host, including Vite's frame", t=>{
  const {project:p,file} = fixture(t)
  const [unit] = importSources(p).kotlin
  const error = new Error(relative(p.root,unit)+":3:16: error: missing")
  mapVirtualError(p,error)
  assert.equal(error.message,"src/Book.card:3:16: error: missing")
  const diagnostic = viteDiagnostic(p,error)
  assert.deepEqual(diagnostic.loc,{file,line:3,column:16})
  assert.match(diagnostic.frame,/fun render\(\) = title\(\)/)
  const resident = Object.assign(new Error("missing"),{location:{
    file:unit,line:3,column:16,endLine:3,endColumn:21,message:"missing"}})
  assert.deepEqual(mapVirtualError(p,resident).location,{
    file,line:3,column:16,endLine:3,endColumn:21,message:"missing"})
})

test("provider ownership, names, mappings and cache containment are checked", t=>{
  const {project:p,src} = fixture(t)
  const provider = compile=>({name:"test",virtualKotlin:{version:1,extensions:[".card"],compile}})
  const valid = {file:"Test.kt",kotlin:"val n = 1"}
  assert.throws(()=>virtualSources(p,[provider(()=>valid),provider(()=>valid)]),/Multiple/)
  for (const file of ["../Bad.kt","/tmp/Bad.kt","Bad.ts"]) {
    assert.throws(()=>virtualSources(p,[provider(()=>({...valid,file}))]),/Invalid virtual/)
  }
  assert.throws(()=>virtualSources(p,[provider(()=>({...valid,mappings:[{generated:0,original:-1,length:2}]}))]),/mapping/)
  writeFileSync(join(src,"Other.card"),"# Another\nfun other() = 0")
  assert.throws(()=>virtualSources(p,[provider(()=>valid)]),/Duplicate/)
  importSources(p)
  mkdirSync(p.cache)
  symlinkSync(src,join(p.cache,"virtual-sources"),"junction")
  assert.throws(()=>materializeVirtualSources(p),/cache directory/)
  assert.ok(!existsSync(join(src,"build")))
})
