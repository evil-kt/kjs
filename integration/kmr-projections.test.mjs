import assert from "node:assert/strict"
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
import test from "node:test"
import {compileProject} from "../tool/compile.mjs"

test("Kotlin → TS alias → Kotlin resolves fields and readonly modifiers using only this call's class",async t=>{
  const base=join(import.meta.dirname,"../.kjs")
  mkdirSync(base,{recursive:true})
  const root=mkdtempSync(join(base,"kmr-return-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,"src"))
  const put=(path,body)=>writeFileSync(join(root,path),typeof body==="string"?body:JSON.stringify(body))
  put("package.json",{name:"kmr-roundtrip",type:"module",dependencies:{vue:"3.5.44"}})
  put("kotlin.json",{name:"books",platform:["kotlin","es"],typescript:{fallback:"error"}})
  put("src/Book.kt",`package books
class Book(val title: String, val pages: Int)
class Album(val title: String, val pages: Int)`)
  const sample=join(import.meta.dirname,"../examples/idea-references/roundtrip")
  put("src/summary.ts",readFileSync(join(sample,"summary.ts"),"utf8"))
  const good=readFileSync(join(sample,"ReadSummary.kt"),"utf8")
  put("src/ReadSummary.kt",good)
  for (const name of ["Flow.kt","Pass.kt","flow.ts"])
    put("src/"+name,readFileSync(join(sample,"../flow",name),"utf8"))
  for (const name of ["Calls.kt","CallHelpers.kt"])
    put("src/"+name,readFileSync(join(sample,"../calls",name),"utf8"))
  for (const name of ["Higher.kt","HigherHelpers.kt"])
    put("src/"+name,readFileSync(join(sample,"../higher",name),"utf8"))
  for (const name of ["Containers.kt","NativeReads.kt"])
    put("src/"+name,readFileSync(join(sample,"../containers",name),"utf8"))
  put("src/TestCalls.kt",`@file:OptIn(ExperimentalJsExport::class)
package books

@JsExport fun testCalls(flag: Boolean) = calls(Book("B", 1), Album("A", 1), flag)
@JsExport fun testHigher() = higher(Book("B",1), Book("C",2), Album("A",1))
@JsExport fun testContainers() = containers(Book("B",1), Album("A",1))
@JsExport fun testNative() = nativeReads(Book("B",1), Album("A",1))`)
  await compileProject(root)
  const {testCalls,testHigher,testContainers,testNative} = await import(pathToFileURL(join(root,".kjs/current/books.mjs")))
  assert.equal(testNative(),"BBBA")
  assert.equal(testContainers(),"B".repeat(10)+"AAA")
  for (const flag of [true,false]) assert.equal(testCalls(flag), "BABAABBBBBBB")
  // Before and after the write, passed/alternate, mapped/another,
  // captured argument, delayed reads, invoked setter and independent album.
  assert.equal(testHigher(), ["BB","CC","CA","BA","B","CCC","C","A"].join(""))
  put("src/ReadSummary.kt",good+`
internal fun invalid(book: Book, album: Album) {
    val result = selectBook(book)
    val wrong: Int = result.title
    println(result.pages)
    result.title = "invalid"
    selectBook(album)
}`)
  await assert.rejects(compileProject(root), error=>{
    for (const part of [/String/,/Int/,/unresolved reference 'pages'/i,/val.*reassigned|read.only/i,/Album.*Book/i])
      assert.match(error.message,part)
    return true
  })
})
