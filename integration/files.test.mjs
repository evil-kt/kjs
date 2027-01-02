import assert from "node:assert/strict"
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { tmpdir } from "node:os"
import test from "node:test"
import { extract } from "tar"
import { build } from "vite"
import { compileProject } from "../tool/compile.mjs"
import { developmentSession } from "../tool/index.mjs"
import { liveModules } from "../tool/live-modules.mjs"
import { kotlinJs } from "../tool/vite.mjs"
import { stageShelf, installShelf } from "../scripts/shelf-project.mjs"

const repo=resolve(import.meta.dirname,"..")
const read=f=>readFileSync(f,"utf8")
const write=(f,s)=>writeFileSync(f,typeof s==="string"?s:JSON.stringify(s))
const compilerOptions={freeCompilerArgs:["-Xir-per-file"]}
function temporary(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-files-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
function timestamps(out) {
  return new Map(readdirSync(out,{recursive:true}).filter(f=>/\.(mjs|d\.mts|d\.kt\.ts)$/.test(f)).map(f=>{
    const s=statSync(join(out,f),{bigint:true})
    return [f.replaceAll("\\","/"),String(s.ino)+"/"+s.mtimeNs]
  }))
}

test("per-file library output is a runnable module graph with declarations and no source dependency",async t=>{
  const root=temporary(t)
  const src=join(root,"src"),dist=join(root,"dist")
  mkdirSync(src)
  write(join(root,"package.json"),{name:"hello",type:"module"})
  write(join(root,"kotlin.json"),{name:"hello",platform:["kotlin","es"],compilerOptions,output:{type:"library",dir:"dist"}})
  write(join(src,"Hello.kt"),`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package sample
@JsExport fun hello(value: String) = prefix() + value`)
  write(join(src,"Support.kt"),'package sample\ninternal fun prefix() = "hello "')
  const ref=join(src,"caller.ts")
  write(ref,'import { hello } from "virtual:kotlin"\nconst text: string = hello("Ada")')
  await compileProject(root)
  assert.equal((await import(pathToFileURL(join(dist,"hello.mjs")))).hello("Ada"),"hello Ada")
  assert.match(read(join(dist,"kotlin_hello/sample/Hello.mjs")),/from ['"]\.\/Support\.mjs/)
  assert.match(read(join(dist,"hello.d.mts")),/Hello\.export\.mjs/)
  const snapshot=timestamps(dist)
  assert.equal((await compileProject(root)).changed,false)
  assert.deepEqual(timestamps(dist),snapshot)
  write(ref,'import {hello} from "virtual:kotlin"\nhello(3)')
  await assert.rejects(compileProject(root),/TS2345/)
  assert.deepEqual(timestamps(dist),snapshot)
})

test("per-file jsinfer export adapters use the same npm Pair class and preserve generic declarations",async t=>{
  const root=temporary(t)
  const src=join(root,"src"),dist=join(root,"dist"),runtime=join(root,"node_modules/@evil-kt/stdlib")
  mkdirSync(src)
  mkdirSync(runtime,{recursive:true})
  await extract({file:join(repo,"examples/klib/consumer/vendor/evil-kt-stdlib-0.0.1-2.5.0.tgz"),cwd:runtime,strip:1})
  write(join(root,"package.json"),{name:"records",type:"module",dependencies:{"@evil-kt/stdlib":"0.0.1-2.5.0"}})
  write(join(root,"kotlin.json"),{name:"records",platform:["kotlin","es"],compilerOptions,
    output:{type:"library",dir:"dist"}})
  copyFileSync(join(repo,"examples/klib/records/src/Records.kt"),join(src,"Records.kt"))
  write(join(src,"caller.ts"),`import {record, preset, entry} from "./Records.kt"
const x: number = record(["user", preset()]).user.meta.rank
const pair: number = entry("name", 2).second
// @ts-expect-error unselected key
record(["name","Ada"]).email`)
  await compileProject(root)
  const file=join(dist,"kotlin_records/example/records/Records")
  assert.doesNotMatch(read(file+".export.d.mts"),/jsinfer|row_[0-9a-f]{24}/)
  assert.match(read(file+".export.d.mts"),/record<const Entries/)
  assert.ok(!existsSync(join(dist,"kotlin-kotlin-stdlib")))
  const {Pair}=await import(pathToFileURL(join(runtime,"dist/stdlib.mjs")))
  const r=await import(pathToFileURL(join(dist,"records.mjs")))
  assert.equal(r.record(["name","Ada"],["preset",r.preset()]).preset.meta.rank,3)
  assert.ok(r.entry("name",4) instanceof Pair)
})

test("direct, default and named imports use one Kotlin module and file-specific types",async t=>{
  const env=process.env.NODE_ENV
  t.after(()=>{ if (env==null) delete process.env.NODE_ENV; else process.env.NODE_ENV=env })
  const root=temporary(t), src=join(root,"src")
  mkdirSync(join(src,"a"),{recursive:true})
  mkdirSync(join(src,"b"),{recursive:true})
  write(join(root,"package.json"),{name:"direct",type:"module"})
  write(join(root,"kotlin.json"),{name:"direct",platform:"browser",compilerOptions})
  const optIn="@file:OptIn(kotlin.js.ExperimentalJsExport::class)\n"
  write(join(src,"a/Item.kt"),optIn+`package a
private var count = 0
@JsExport fun next(): Int { return ++count }`)
  write(join(src,"b/Item.kt"),optIn+`@file:JsFileName("NamedItem")
package b
@JsExport fun greet(who: String): String = "Hi " + who`)
  const entry=join(src,"entry.ts")
  const program=`import { next } from "./a/Item.kt"
import { greet } from "./b/Item.kt"
import { next as fromRoot } from "virtual:kotlin"
import { next as named } from "virtual:kotlin/direct"
export const output = [next===fromRoot,fromRoot===named,next(),named(),fromRoot(),greet("Ada")]`
  write(entry,program)
  const bundle=await build({root,configFile:false,logLevel:"error",plugins:[kotlinJs()],
    build:{lib:{entry,formats:["es"]},write:false,minify:false}})
  const js=[bundle].flat().flatMap(b=>b.output).find(c=>c.isEntry)
  assert.equal(js.moduleIds.filter(s=>s.endsWith("/a/Item.export.mjs")).length,1)
  const loaded=await import("data:text/javascript;base64,"+Buffer.from(js.code).toString("base64"))
  assert.deepEqual(loaded.output,[true,true,1,2,3,"Hi Ada"])
  const manifest=JSON.parse(read(join(root,".kjs/current/kt-modules.json")))
  assert.deepEqual(Object.keys(manifest).sort(),["src/a/Item.kt","src/b/Item.kt"])
  assert.match(manifest["src/b/Item.kt"],/\/b\/NamedItem\.export\.mjs$/)
  write(entry,program.replace('from "./b/Item.kt"','from "./a/Item.kt"'))
  await assert.rejects(compileProject(root),/TS2305|TS2459/)
  write(entry,program.replace('greet("Ada")','greet(42)'))
  await assert.rejects(compileProject(root),/TS2345/)
})

test("a standalone TS API calling back into Kotlin links the same per-file adapter as Vite",async t=>{
  const root=temporary(t), src=join(root,"src")
  mkdirSync(src)
  write(join(root,"package.json"),{name:"cycle",type:"module"})
  write(join(root,"kotlin.json"),{name:"cycle",platform:["kotlin","es"],compilerOptions,
    typescript:{api:"src/api.ts"},output:{type:"library",dir:"dist"}})
  write(join(src,"api.ts"),`import { increment } from "./Math.kt"
export function twice(n: number): number { return increment(increment(n)) }`)
  write(join(src,"Math.kt"),`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package sample
import dev.kjs.tables.twice
@JsExport fun increment(n: Int): Int = n+1
@JsExport fun callTs(): Int = twice(3).toInt()`)
  await compileProject(root)
  const api=read(join(root,"dist/cycle.api.mjs"))
  assert.match(api,/Math\.export\.mjs/)
  assert.doesNotMatch(api,/\.kt["']/)
  assert.equal((await import(pathToFileURL(join(root,"dist/cycle.mjs")))).callTs(),5)
})

test("plain Kotlin without a component adapter incrementally checks inferred returns, explicit functions and errors",async t=>{
  const root=temporary(t), src=join(root,"src"), out=join(root,".kjs/dev")
  mkdirSync(src)
  write(join(root,"package.json"),{name:"plain",type:"module"})
  write(join(root,"kotlin.json"),{name:"plain",platform:"browser",compilerOptions})
  const exported=join(src,"Counter.kt"), helper=join(src,"Helper.kt")
  const original=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package core
@JsExport fun value() = inc(1)
@JsExport fun label(): String = "first"`
  write(exported,original)
  write(helper,"package core\ninternal fun inc(n: Int): Int { return n + 1 }")
  write(join(src,"main.ts"),'import { value } from "./Counter.kt"\nconsole.log(value())')
  const session=developmentSession(root)
  try {
    const first=await session.build()
    assert.deepEqual(first.graph.components,{})
    const live=liveModules()
    const apply=result=>live.apply({...result.stats,entry:result.js})
    apply(first)
    let snapshot=timestamps(out)
    async function change(file,text,expected) {
      write(file,text)
      const result=await session.build()
      assert.equal(result.stats.fir,"resident")
      assert.equal(result.stats.backend,"resident")
      assert.equal(result.stats.mode,"incremental")
      assert.deepEqual(result.stats.files,[expected+".kt"])
      assert.deepEqual(result.update.changed,[])
      const path="kotlin_plain/core/"+expected+".mjs"
      assert.equal(result.stats.emitted,path)
      assert.deepEqual(result.changedModules,[join(out,path)])
      const id=live.resolve("./"+path,live.entry)
      assert.deepEqual(apply(result),[id])
      assert.equal(live.load(id),read(join(out,path)))
      const after=timestamps(out)
      assert.equal(snapshot.size,after.size)
      assert.deepEqual([...after].filter(([f,time])=>time!==snapshot.get(f)).map(([f])=>f),[path])
      snapshot=after
    }
    await change(helper,"package core\ninternal fun inc(n: Int): Int { return n + 2 }","Helper")
    await change(exported,original.replace("inc(1)","inc(2)"),"Counter")
    write(exported,original.replace("inc(1)","undefinedFunction()"))
    await assert.rejects(session.build(),/undefinedFunction/)
    assert.deepEqual(timestamps(out),snapshot)
    await change(exported,original.replace("first","second"),"Counter")
    const load = async () => {
      const dest=mkdtempSync(join(root,"snapshot-"))
      cpSync(out,dest,{recursive:true})
      return import(pathToFileURL(join(dest,"plain.mjs")))
    }
    const updated=await load()
    assert.equal(updated.value(),3)
    assert.equal(updated.label(),"second")
    write(exported,original.replace("inc(1)",'"changed"'))
    const reset=await session.build()
    assert.equal(reset.stats.mode,"cold")
    assert.ok(reset.graph)
    assert.equal((await load()).value(),"changed")
    assert.match(read(join(out,"kotlin_plain/core/Counter.export.d.mts")),/value\(\): string/)
  } finally {await session.close()}
})

test("ordinary Kotlin files on a direct-import shelf emit one implementation while retaining all adapters",async t=>{
  const root=temporary(t), out=join(root,".kjs/dev")
  stageShelf(root,{direct:true})
  installShelf(root)
  const session=developmentSession(root)
  try {
    const first=await session.build()
    assert.equal(Object.keys(first.graph.components).length,6)
    assert.ok(existsSync(first.graph.registry))
    const index=JSON.parse(read(join(out,"kt-modules.json")))
    assert.deepEqual(Object.keys(index).sort(),[
      "src/App.kt","src/BookCard.kt","src/BookCover.kt","src/Progress.kt","src/ProgressEditor.kt",
      "src/Shelf.kt","src/ShelfFilters.kt","src/ShelfHeader.kt","src/WindowTitle.kt"])
    assert.match(read(join(out,"kotlin_shelf/shelf/ShelfHeader.mjs")),/from ['"]\.\/HeaderTitle\.mjs/)
    assert.match(read(join(out,"kotlin_shelf/shelf/HeaderTitle.mjs")),/from ['"]\.\/Labels\.mjs/)
    assert.match(read(join(out,"kotlin_shelf/shelf/BookCover.mjs")),/from ['"]\.\/Labels\.mjs/)
    const api=join(root,"src/catalog.ts"), input=read(api)
    const types=timestamps(out)
    for (const author of ["first","second"]) {
      write(api,input.replace("陆闻舟",author))
      assert.equal((await session.build()).changed,false)
    }
    write(api,input.replace("percentage(page,",'percentage("oops",'))
    await assert.rejects(session.build(),/TS2345/)
    write(api,input)
    assert.equal((await session.build()).changed,false)
    assert.deepEqual(timestamps(out),types)
    for (const [name,from,to] of [
      ["HeaderTitle","私人阅读空间","书房"],["Labels","text.trim()",'text.trim() + "!"'],
      ["WindowTitle","我的书架","书目"],["Progress","* 100","* 99"],
      ["ShelfHeader","headerTitle()","headerTitle().uppercase()"],["Labels",' + "!"',' + "?"']
    ]) {
      const source=join(root,"src/"+name+".kt")
      const before=timestamps(out)
      write(source,read(source).replace(from,to))
      const result=await session.build()
      const path="kotlin_shelf/shelf/"+name+".mjs"
      assert.equal(result.stats.backend,"resident")
      assert.equal(result.stats.fir,"resident")
      assert.deepEqual(result.stats.files,[name+".kt"])
      assert.deepEqual(result.changedModules,[join(out,path)])
      assert.deepEqual(result.update.changed,name==="ShelfHeader"?["shelf.ShelfHeader"]:[])
      const after=timestamps(out)
      assert.equal(before.size,after.size)
      assert.deepEqual([...after].filter(([f,v])=>before.get(f)!==v).map(([f])=>f),[path])
    }
  } finally { await session.close() }
})

test("two interleaved component files update atomically and unsafe changes reset the graph",async t=>{
  const root=temporary(t)
  stageShelf(root)
  installShelf(root)
  const s=developmentSession(root)
  const header=join(root,"src/ShelfHeader.kt"),cover=join(root,"src/BookCover.kt")
  const h=read(header),c=read(cover)
  const out=join(root,".kjs/dev")
  try {
    const init=await s.build({})
    assert.equal(Object.keys(init.graph.components).length,6)
    let before=timestamps(out)
    async function edit(file,source,member,mode) {
      write(file,source)
      const result=await s.build({})
      const path="kotlin_shelf/shelf/"+member+".mjs"
      assert.equal(result.stats.mode,mode)
      assert.deepEqual(result.changedModules,[join(out,path)])
      if (mode==="incremental") {
        assert.equal(result.stats.backend,"resident")
        assert.equal(result.stats.fir,"resident")
        assert.equal(result.stats.emitted,path)
        assert.deepEqual(result.stats.files,[member+".kt"])
      }
      const after=timestamps(out)
      assert.equal(before.size,after.size)
      assert.deepEqual([...after].filter(([f,v])=>before.get(f)!==v).map(([f])=>f),[path])
      before=after
      return read(join(out,path))
    }
    assert.match(await edit(header,h.replace("私人阅读空间","temporary"),"ShelfHeader","text"),/temporary/)
    const expr = 'subtitle.split(" ").joinToString(" ") { capitalize(it) }'
    await edit(cover,c.replace(expr,"subtitle.uppercase()"),"BookCover","incremental")
    assert.match(read(join(out,"kotlin_shelf/shelf/ShelfHeader.mjs")),/temporary/)
    await edit(header,h,"ShelfHeader","text")
    await edit(cover,c,"BookCover","incremental")
    write(header,h.replace('"私人阅读空间"', "missingSymbol()"))
    await assert.rejects(s.build({}),/missingSymbol/)
    assert.deepEqual(timestamps(out),before)
    await edit(header,h.replace('"私人阅读空间"', '"fixed".uppercase()'),"ShelfHeader","incremental")
    write(header,h+"\ninternal fun newDeclaration() = 3\n")
    const added=await s.build({})
    assert.equal(added.stats.backend,"resident")
    assert.deepEqual(added.stats.files,["ShelfHeader.kt"])
    write(header,h+"\nclass ExtraType\n")
    assert.deepEqual((await s.build({})).stats.files,["ShelfHeader.kt"])
    write(header,h+"\ninterface ExtraType\n")
    assert.ok((await s.build({})).graph, "changing the class hierarchy requires a fresh graph")
  } finally {await s.close()}
})
