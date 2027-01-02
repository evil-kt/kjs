import assert from "node:assert/strict"
import test from "node:test"
import { cpSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { developmentSession } from "../tool/index.mjs"
import { stageShelf, installShelf } from "../scripts/shelf-project.mjs"
import { shelfAbiEdits } from "../scripts/shelf-abi.mjs"

function project(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-abi-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const out=join(root,".kjs/dev")
  const path=name=>join(root,"src",name+".kt")
  const write=(name,text)=>writeFileSync(path(name),text)
  const read=name=>readFileSync(path(name),"utf8")
  function snapshot() {
    return new Map(readdirSync(out,{recursive:true}).filter(path=>/\.(mjs|d\.mts|d\.kt\.ts)$/.test(path)).map(path=>{
      const {ino,mtimeNs}=statSync(join(out,path),{bigint:true})
      return [path,ino+":"+mtimeNs]
    }))
  }
  async function current() {
    const folder=mkdtempSync(join(root,"snapshot-"))
    cpSync(out,folder,{recursive:true})
    return import(pathToFileURL(join(folder,"plain.mjs")))
  }
  return {root,out,read,write,snapshot,current}
}

function compiled(result,files) {
  assert.equal(result.stats.mode,"incremental")
  assert.equal(result.stats.fir,"resident")
  assert.equal(result.stats.backend,"resident")
  assert.deepEqual(result.stats.files.toSorted(),files.map(f=>f+".kt").sort())
  assert.equal(result.graph,undefined)
}

function plainProject(t) {
  const fixture=project(t)
  mkdirSync(join(fixture.root,"src"))
  writeFileSync(join(fixture.root,"package.json"),'{"name":"plain","type":"module"}')
  writeFileSync(join(fixture.root,"kotlin.json"),JSON.stringify({name:"plain",platform:"browser"}))
  return fixture
}

function multiPlatformProject(t) {
  const fixture=plainProject(t)
  const common=join(fixture.root,"src","Common.kt")
  writeFileSync(join(fixture.root,"kotlin.json"),JSON.stringify({name:"plain",platform:"browser",
    compilerOptions:{freeCompilerArgs:["-Xmulti-platform","-Xcommon-sources="+common]}}))
  return fixture
}

test("同时编辑公共和 JS 源码时，公共文件仍不能引用 JS 专有函数",async t=>{
  const {root,write,snapshot,current}=multiPlatformProject(t)
  const js=n=>write("Js","package demo\nfun jsOnly(): Int = 5\nfun result(): Int = shared() + "+n)
  write("Common","package demo\ninternal fun shared(): Int = 1")
  js(1)
  const session=developmentSession(root)
  try {
    await session.build()
    const before=snapshot()
    write("Common","package demo\ninternal fun shared(): Int = jsOnly()")
    js(2)
    await assert.rejects(session.build(),/Common\.kt.*unresolved reference.*jsOnly/i)
    assert.deepEqual(snapshot(),before)
    assert.equal((await current()).result(),2)
    write("Common","package demo\ninternal fun shared(): Int = 3")
    await session.build()
    assert.equal((await current()).result(),5)
  } finally {await session.close()}
})

test("公共源码的可选 JVM 注解在单独编辑和混合编辑后都有效",async t=>{
  const {root,write,current}=multiPlatformProject(t)
  const common=n=>write("Common",'package demo\n@kotlin.jvm.JvmName("sharedValue")\ninternal fun shared(): Int = '+n)
  const js=n=>write("Js","package demo\nfun result(): Int = shared() + "+n)
  common(1)
  js(1)
  const session=developmentSession(root)
  try {
    await session.build()
    common(2)
    compiled(await session.build(),["Common"])
    assert.equal((await current()).result(),3)
    common(3)
    js(2)
    await session.build()
    assert.equal((await current()).result(),5)
  } finally {await session.close()}
})

test("wildcard imports track newly applicable overloads, ambiguity, recovery and removal",async t=>{
  const {root,write,snapshot,current}=plainProject(t)
  write("Fallback",'package fallback\ninternal fun render(x: Any): String = "any:" + x')
  const initial='package preferred\ninternal fun marker(): String = "unused"'
  write("Preferred",initial)
  write("Other",'package unrelated\ninternal fun render(x: String): String = "other:" + x')
  const caller='package shelf\nimport fallback.*\ninternal fun label() = render("book")'
  write("Caller",caller)
  write("Entry","package shelf\nfun result(): String = label()")
  const session=developmentSession(root)
  try {
    await session.build()
    assert.equal((await current()).result(),"any:book")
    const both=caller.replace("import fallback.*","import fallback.*\nimport preferred.*")
    write("Caller",both)
    compiled(await session.build(),["Caller"])
    write("Preferred",initial+'\ninternal fun render(x: String): String = "string:" + x')
    compiled(await session.build(),["Preferred","Caller"])
    assert.equal((await current()).result(),"string:book")
    const before=snapshot()
    write("Preferred",initial+'\ninternal fun render(x: Any): String = "bad:" + x')
    await assert.rejects(session.build(),/Caller.kt.*ambigu/i)
    assert.deepEqual(snapshot(),before)
    assert.equal((await current()).result(),"string:book")
    write("Preferred",initial)
    compiled(await session.build(),["Preferred","Caller"])
    assert.equal((await current()).result(),"any:book")
    const stable=snapshot()
    write("Preferred",initial.replace("package preferred","package renamed"))
    await assert.rejects(session.build(),/Caller.kt.*unresolved reference.*preferred/i)
    assert.deepEqual(snapshot(),stable)
    write("Preferred",initial)
    write("Caller",caller)
    compiled(await session.build(),["Caller"])
    write("Preferred",initial+'\ninternal fun render(x: String): String = "late:" + x')
    compiled(await session.build(),["Preferred"])
    assert.equal((await current()).result(),"any:book")
  } finally {await session.close()}
})

test("primary constructor defaults and property types recheck the class and its callers",async t=>{
  const {root,write,current,snapshot}=plainProject(t)
  const original='package shelf\ninternal class Book(val title: String)'
  const changed='package shelf\ninternal class Book(val title: String, val edition: Int = 2)'
  write("Book",original)
  write("Factory",'package shelf\nimport shelf.Book as Volume\ninternal fun book(): Volume = Volume("first")')
  write("Reference",'package shelf\ninternal fun reference(): (String) -> Book = ::Book')
  write("Read",'package shelf\ninternal fun read(book: Book): String = book.title')
  write("Other",'package music\ninternal class Book(val title: String)')
  write("Entry","package shelf\nfun result(): String = read(book())")
  const session=developmentSession(root)
  try {
    await session.build()
    assert.equal((await current()).result(),"first")
    write("Book",changed)
    compiled(await session.build(),["Book","Factory","Reference"])
    write("Read",'package shelf\ninternal fun read(book: Book): String = book.title + book.edition')
    compiled(await session.build(),["Read"])
    assert.equal((await current()).result(),"first2")
    const before=snapshot()
    write("Book",changed.replace(" = 2",""))
    await assert.rejects(session.build(),/Factory.kt.*no value passed.*edition/i)
    assert.deepEqual(snapshot(),before)
    assert.equal((await current()).result(),"first2")
    write("Book",changed.replace("Int = 2",'String = "II"'))
    compiled(await session.build(),["Book","Factory","Read","Reference"])
    assert.equal((await current()).result(),"firstII")
    write("Read",'package shelf\ninternal fun read(book: Book): String = book.title')
    write("Book",original)
    compiled(await session.build(),["Book","Factory","Read","Reference"])
    assert.equal((await current()).result(),"first")
  } finally {await session.close()}
})

test("shelf ABI edits, new JS exports and invalid callers are published as complete groups",async t=>{
  const {root,out,read,write,snapshot}=project(t)
  stageShelf(root,{direct:true})
  installShelf(root)
  const session=developmentSession(root)
  try {
    const first=await session.build()
    const original=read("Labels"), header=read("HeaderTitle")
    assert.equal(first.stats.sources,22)
    let previous=snapshot()
    for (const edit of shelfAbiEdits(1)) {
      write(edit.member,edit.code)
      const result=await session.build()
      compiled(result,edit.files)
      const expected=edit.outputs.map(name=>join("kotlin_shelf","shelf",name+".mjs")).sort()
      assert.deepEqual(result.changedModules.map(p=>p.slice(out.length+1)).sort(),expected)
      const next=snapshot()
      assert.equal(next.size,previous.size)
      assert.deepEqual([...next].filter(([path,v])=>previous.get(path)!==v).map(([path])=>path).sort(),expected)
      previous=next
    }
    const valid=read("Labels")
    write("Labels",valid.replace('suffix: String = "!"','suffix: String'))
    await assert.rejects(session.build(),err=>{
      assert.match(err.message,/no value passed.*suffix/i)
      assert.match(err.message,/HeaderTitle\.kt/)
      assert.match(err.message,/BookCover\.kt/)
      return true
    })
    assert.deepEqual(snapshot(),previous)
    write("Labels",valid)
    assert.equal((await session.build()).changed,false)
    // Removing the function also invalidates an aliased import.
    write("Labels",original)
    await assert.rejects(session.build(),/unresolved reference.*decorate1/i)
    assert.deepEqual(snapshot(),previous)
    write("HeaderTitle",header)
    compiled(await session.build(),["Labels","BookCover","HeaderTitle"])
    const before=read("ShelfHeader")
    write("ShelfHeader",before.replace("package shelf","package shelf\nimport kotlin.text.uppercase as caps")
      .replace("headerTitle()","headerTitle().caps()"))
    compiled(await session.build(),["ShelfHeader"])
    write("ShelfHeader",before)
    compiled(await session.build(),["ShelfHeader"])
    const title=read("WindowTitle")
    const optional=title.replace("pageTitle()", 'pageTitle(suffix: String = "!")').trimEnd()+" + suffix\n"
    const declaration=()=>readFileSync(join(out,"kotlin_shelf/shelf/WindowTitle.export.d.mts"),"utf8")
    write("WindowTitle",optional)
    compiled(await session.build(),["WindowTitle"])
    assert.match(declaration(),/pageTitle\(suffix\?: string\)/)
    write("WindowTitle",optional+'\n@JsExport fun extra(n: Int): String = n.toString()\n')
    compiled(await session.build(),["WindowTitle"])
    assert.match(declaration(),/extra\(n: number\)/)
    const validApi=snapshot()
    write("WindowTitle",optional.replace(' = "!"',''))
    await assert.rejects(session.build(),/TS2554/)
    assert.deepEqual(snapshot(),validApi)
    const main=join(root,"src/main.ts"), originalTS=readFileSync(main,"utf8")
    writeFileSync(main,originalTS.replace("= pageTitle()",'= pageTitle("!")'))
    const repaired=await session.build()
    assert.equal(repaired.graph,undefined)
    assert.match(declaration(),/pageTitle\(suffix: string\)/)
    assert.doesNotMatch(declaration(),/extra\(/)
    writeFileSync(main,originalTS)
    write("WindowTitle",title)
    compiled(await session.build(),["WindowTitle"])
    assert.match(declaration(),/pageTitle\(\)/)
  } finally {await session.close()}
})

test("an inferred return propagates to a fixed signature, overloads are reselected, unrelated names stay clean",async t=>{
  const {root,write,current,snapshot}=plainProject(t)
  const producer=`package model
internal fun item() = "sample"
internal fun render(x: Any): String = "any:" + x.toString()`
  write("Producer",producer)
  write("Bridge","package layer\nimport model.item as value\ninternal fun relay() = value()")
  write("Use","package view\nimport model.render\nimport layer.relay\ninternal fun text(): String = render(relay())")
  write("Other","package unrelated\ninternal fun item(): String = \"other\"")
  write("Entry",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package app
import view.text
import unrelated.item
@JsExport fun result(): String = text() + "/" + item()`)
  const session=developmentSession(root)
  try {
    await session.build()
    assert.equal((await current()).result(),"any:sample/other")
    const over=producer+'\ninternal fun render(x: String): String = "string:" + x'
    write("Producer",over)
    compiled(await session.build(),["Producer","Use"])
    assert.equal((await current()).result(),"string:sample/other")
    write("Producer",over.replace('"sample"',"42"))
    compiled(await session.build(),["Producer","Bridge","Use"])
    assert.equal((await current()).result(),"any:42/other")
    write("Producer",over.replace('"sample"',"44"))
    compiled(await session.build(),["Producer"])
    assert.equal((await current()).result(),"any:44/other")
    write("Producer",over)
    compiled(await session.build(),["Producer","Bridge","Use"])
    assert.equal((await current()).result(),"string:sample/other")
    const prev=snapshot()
    write("Producer",over.replace("fun item()","fun item(key: Int)"))
    await assert.rejects(session.build(),/Bridge.kt.*no value passed/i)
    assert.deepEqual(snapshot(),prev)
    write("Bridge","package layer\nimport model.item as value\ninternal fun relay() = value(9)")
    compiled(await session.build(),["Producer","Bridge"])
    assert.equal((await current()).result(),"string:sample/other")
    write("Producer",producer)
    write("Bridge","package layer\nimport model.item as value\ninternal fun relay() = value()")
    compiled(await session.build(),["Producer","Bridge","Use"])
    assert.equal((await current()).result(),"any:sample/other")
  } finally {await session.close()}
})
