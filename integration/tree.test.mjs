import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync,
  rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { pathToFileURL } from "node:url"
import { developmentSession } from "../tool/index.mjs"
import { compileProject } from "../tool/compile.mjs"
import { stageShelf } from "../scripts/shelf-project.mjs"
import { treeShelf } from "../scripts/shelf-tree.mjs"

const read=path=>readFileSync(path,"utf8")
const optIn="@file:OptIn(kotlin.js.ExperimentalJsExport::class)\n"
function fixture(t,shelf=false) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-tree-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const src=join(root,"src"), out=join(root,".kjs/dev")
  const options={name:"plain",platform:"browser",compilerOptions:{freeCompilerArgs:["-Xir-per-file"]}}
  if (shelf) {
    stageShelf(root,true,true,true)
    execFileSync("npm",["install","--ignore-scripts","--include=dev","--no-fund","--no-audit"],{cwd:root})
  } else {
    mkdirSync(src)
    writeFileSync(join(root,"package.json"),'{"name":"plain","type":"module"}')
    writeFileSync(join(root,"kotlin.json"),JSON.stringify(options))
  }
  const file=n=>join(src,n+".kt")
  const write=(n,text)=>writeFileSync(file(n),text)
  const remove=n=>rmSync(file(n))
  const move=(a,b)=>renameSync(file(a),file(b))
  const snapshot=()=>new Map(readdirSync(out,{recursive:true}).filter(f=>/\.(mjs|mjs\.map|d\.mts|d\.kt\.ts|json|kt)$/.test(f)).map(f=>{
    const {ino,mtimeNs}=statSync(join(out,f),{bigint:true})
    return [f,ino+":"+mtimeNs]
  }))
  const run=async()=>{
    const copy=mkdtempSync(join(root,"snapshot-"))
    cpSync(out,copy,{recursive:true})
    return import(pathToFileURL(join(copy,"plain.mjs")))
  }
  return {root,src,out,options,file,write,remove,move,snapshot,run}
}

async function step(session,...files) {
  const result=await session.build()
  assert.equal(result.stats.mode,"incremental")
  assert.equal(result.stats.fir,"resident")
  assert.equal(result.stats.backend,"resident")
  assert.deepEqual(result.stats.files.toSorted(),files.map(f=>f+".kt").sort())
  assert.equal(result.graph,undefined)
  return result
}

test("shelf source additions, moves, deletion, recreation and a shared class stay resident",async t=>{
  const {root,out,src,file,write,move,snapshot}=fixture(t,true)
  const edits=treeShelf(root)
  const session=developmentSession(root)
  try {
    const first=await session.build()
    assert.equal(first.stats.sources,23)
    for (const edit of edits(1)) {
      const before=snapshot()
      edit.apply()
      const result=await step(session,...edit.files)
      assert.equal(result.stats.sources,["add","move"].includes(edit.kind)?24:23)
      const after=snapshot()
      const written=[...after].filter(([f,v])=>before.get(f)!==v).map(([f])=>basename(f)).sort()
      const removed=[...before.keys()].filter(f=>!after.has(f)).map(f=>basename(f)).sort()
      assert.deepEqual(written,edit.written.map(f=>f+".mjs").sort())
      assert.deepEqual(removed,edit.removed.map(f=>f+".mjs").sort())
      assert.deepEqual(result.changedModules.map(p=>basename(p)).sort(),written)
      assert.deepEqual(result.removedModules.map(p=>basename(p)).sort(),removed)
      if (edit.kind==="move") assert.match(read(join(out,"kotlin_shelf/shelf/HeaderTitle.mjs")),/from ['"]\.\/Moved\.mjs/)
      if (edit.kind==="method") assert.deepEqual(result.stats.abi,["shelf.LabelsForShelf.title"])
    }
    const before=snapshot()
    move("Presentation","format/Presentation")
    const moved=await step(session,"Presentation")
    assert.deepEqual(moved.stats.sourcePaths,[file("format/Presentation")])
    assert.equal(moved.changed,false)
    assert.deepEqual(snapshot(),before)
    const original=read(file("format/Presentation"))
    write("format/Presentation",original.replace("fun cover","fun renamed"))
    await assert.rejects(session.build(),/BookCover\.kt.*unresolved reference.*cover/i)
    assert.deepEqual(snapshot(),before)
    write("format/Presentation",original)
    assert.equal((await session.build()).changed,false)
    move("format/Presentation","Design")
    const renamed=await step(session,"Design")
    assert.deepEqual(renamed.changedModules.map(f=>basename(f)).sort(),["BookCover.mjs","Design.mjs","HeaderTitle.mjs"])
    assert.ok(!existsSync(join(out,"kotlin_shelf/shelf/Presentation.mjs")))
    // A component whose KSP contract stays identical can be moved to
    // another source folder with the same package and file name.
    mkdirSync(join(src,"parts"))
    move("ShelfHeader","parts/ShelfHeader")
    const component=await step(session,"ShelfHeader")
    // The public .kt entry and its mirror moved, but no implementation
    // or JS barrel should be republished for a same-package relocation.
    assert.equal(component.changed,true)
    assert.deepEqual(component.changedModules,[])
    assert.deepEqual(component.removedModules,[])
    const manifest=JSON.parse(read(join(out,"kt-modules.json")))
    assert.ok(!manifest["src/ShelfHeader.kt"])
    assert.match(manifest["src/parts/ShelfHeader.kt"],/ShelfHeader\.export\.mjs$/)
    assert.ok(!existsSync(join(out,"kt/src/ShelfHeader.d.kt.ts")))
    assert.ok(existsSync(join(out,"kt/src/parts/ShelfHeader.d.kt.ts")))
    assert.deepEqual(component.relocated,{"shelf.ShelfHeader":"src/parts/ShelfHeader.kt"})
    const header=read(file("parts/ShelfHeader"))
    write("parts/ShelfHeader",header.replace("override val body","private fun captionText(): String = headerTitle()\n    override val body")
      .replace("span(headerTitle()","span(captionText()"))
    assert.deepEqual((await step(session,"ShelfHeader")).update.changed,["shelf.ShelfHeader"])
  } finally {await session.close()}
})

test("member names, property types and overloads invalidate only the right class's consumers",async t=>{
  const {root,write,remove,run,snapshot}=fixture(t)
  const style=`package shelf
internal class Style {
    fun heading(value: Any): String = "A" + value.toString()
    fun cover(): String = "C"
    val mark = "!"
}`
  const title='package shelf\ninternal fun title(): String = Style().heading("x")'
  write("Style",style)
  write("Title",title)
  write("Cover",'package shelf\ninternal fun cover(): String = Style().cover()')
  write("Mark",'package shelf\ninternal fun mark(): String = Style().mark.toString()')
  write("Other",'package shelf\ninternal class Other { fun heading() = "D" }')
  write("Twin",'package shelf\ninternal fun twin(): String = Other().heading()')
  write("Entry",optIn+'package shelf\n@JsExport fun answer(): String = title() + cover() + mark() + twin()')
  const session=developmentSession(root)
  try {
    await session.build()
    assert.equal((await run()).answer(),"AxC!D")
    const over=style.replace("fun cover", 'fun heading(value: String): String = "B" + value\n    fun cover')
    write("Style",over)
    await step(session,"Style","Title")
    assert.equal((await run()).answer(),"BxC!D")
    write("Style",style)
    await step(session,"Style","Title")
    assert.equal((await run()).answer(),"AxC!D")
    const typed=style.replace('mark = "!"','mark = 7')
    write("Style",typed)
    await step(session,"Style","Mark")
    assert.equal((await run()).answer(),"AxC7D")
    const defaults=typed.replace("value: Any)","value: Any, suffix: String = \"~\")").replace("value.toString()","value.toString() + suffix")
    write("Style",defaults)
    await step(session,"Style","Title")
    assert.equal((await run()).answer(),"Ax~C7D")
    write("Title",title.replace('("x")','("x", "+")'))
    await step(session,"Title")
    assert.equal((await run()).answer(),"Ax+C7D")
    const before=snapshot()
    remove("Style")
    await assert.rejects(session.build(),/unresolved reference.*Style/i)
    assert.deepEqual(snapshot(),before)
    write("Style",defaults)
    assert.equal((await session.build()).changed,false)
    write("Style",defaults.replace("fun cover()","fun subtitle()"))
    await assert.rejects(session.build(),/Cover\.kt.*unresolved reference.*cover/i)
    write("Cover",'package shelf\ninternal fun cover(): String = Style().subtitle()')
    await step(session,"Cover","Style")
    assert.equal((await run()).answer(),"Ax+C7D")
  } finally {await session.close()}
})

test("public files update the entry, direct TS paths and declarations together, with rollback",async t=>{
  const {root,out,src,write,remove,move,snapshot,run}=fixture(t)
  write("Entry",optIn+'package lib\n@JsExport fun initial(): Int = 1')
  const script=join(src,"use.ts")
  writeFileSync(script,'import {initial} from "./Entry.kt"\ninitial()')
  const extra=optIn+'package lib\n@JsExport fun extra() = "ok"'
  const session=developmentSession(root)
  const manifest=()=>JSON.parse(read(join(out,"kt-modules.json")))
  try {
    await session.build()
    write("Fresh",extra)
    await step(session,"Fresh")
    assert.equal((await run()).extra(),"ok")
    assert.match(read(join(out,"plain.d.mts")),/Fresh\.export/)
    const ts='import {extra} from "./Fresh.kt"\nconst result: string=extra()'
    writeFileSync(script,ts)
    await session.build()
    const good=snapshot()
    move("Fresh","Public")
    await assert.rejects(session.build(),/TS2307/)
    assert.deepEqual(snapshot(),good)
    writeFileSync(script,ts.replace("Fresh","Public"))
    const repaired=await session.build()
    assert.equal(repaired.graph,undefined)
    assert.ok(manifest()["src/Public.kt"])
    assert.ok(!manifest()["src/Fresh.kt"])
    for (const suffix of [".mjs",".export.mjs",".export.d.mts"])
      assert.ok(!existsSync(join(out,"kotlin_plain/lib/Fresh"+suffix)))
    assert.ok(!existsSync(join(out,"kt/src/Fresh.d.kt.ts")))
    assert.equal((await run()).extra(),"ok")
    writeFileSync(script,"export {}")
    remove("Public")
    await step(session)
    assert.ok(!("extra" in await run()))
    assert.ok(!manifest()["src/Public.kt"])
    assert.doesNotMatch(read(join(out,"plain.d.mts")),/Public|Fresh/)
    write("Entry",optIn+'package lib\n@JsExport fun initial(): Int = 2')
    await step(session,"Entry")
    assert.equal((await run()).initial(),2)
    remove("Entry")
    await step(session)
    assert.deepEqual(manifest(),{})
    assert.ok(!("initial" in await run()))
    write("Again",extra)
    await step(session,"Again")
    assert.equal((await run()).extra(),"ok")
  } finally {await session.close()}
})

test("publishing a renamed source removes only unchanged old library outputs",async t=>{
  const {root,options,write,move}=fixture(t)
  writeFileSync(join(root,"kotlin.json"),JSON.stringify({...options,output:{dir:"dist"}}))
  write("Old",optIn+'package api\n@JsExport fun renamed(): String = "ok"')
  await compileProject(root)
  const dir=join(root,"dist/kotlin_plain/api")
  assert.ok(existsSync(join(dir,"Old.mjs")))
  writeFileSync(join(dir,"Old.export.d.mts"),"// manually modified")
  writeFileSync(join(dir,"other.mjs"),"export {}")
  move("Old","New")
  await compileProject(root)
  assert.ok(existsSync(join(dir,"New.mjs")))
  assert.ok(!existsSync(join(dir,"Old.mjs")))
  assert.ok(!existsSync(join(dir,"Old.export.mjs")))
  assert.equal(read(join(dir,"Old.export.d.mts")),"// manually modified")
  assert.equal(read(join(dir,"other.mjs")),"export {}")
})
