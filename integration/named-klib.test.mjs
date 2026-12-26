import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { extract } from "tar"
import ts from "typescript"
import { compileProject } from "../tool/compile.mjs"
import { projectionLibraries } from "../tool/klib.mjs"

const shared="@evil-kt/stdlib"
const read=f=>readFileSync(f,"utf8")
const put=(file,value)=>{
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,typeof value==="string"?value:JSON.stringify(value,null,2))
}

test("TS named types and callable class operations survive npm and a KLIB-only boundary",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-named-klib-")))
  t.after(()=>rmSync(root,{force:true,recursive:true}))
  const npm=join(root,"node_modules"), runtime=join(npm,shared)
  mkdirSync(runtime,{recursive:true})
  await extract({file:join(import.meta.dirname,"../examples/klib/consumer/vendor/evil-kt-stdlib-0.0.1-2.5.0.tgz"),cwd:runtime,strip:1})
  const models=join(npm,"models")
  put(join(models,"package.json"),{name:"models",version:"1.0.0",type:"module",
    exports:{".":{types:"./index.d.mts",import:"./index.mjs"}}})
  put(join(models,"index.d.mts"),`
    export interface Book { readonly id: number; title: string }
    export type Label = Pick<Book,"title">
    declare const identity: unique symbol
    declare const other: unique symbol
    export interface Id {readonly [identity]: true; readonly id:string}
    export interface WrongId {readonly [other]: true; readonly id:string}
    export interface Shelf {
      readonly next: Shelf
      find(key:"id"):number
      find(key:"title"):string
    }
    export function shelf():Shelf
    export function identifier():Id
    export function wrongId():WrongId
    export interface Page<T> { current: T; readonly items: readonly T[] }
    export interface Wide { ${Array.from({length:501},(_,i)=>"child"+i+": {value:string}").join("; ")} }
    export class Box<T extends object> {
      private value
      constructor(value: T)
      get<K extends keyof T>(key: K): T[K]
      static create<T extends object>(value: T): Box<T>
    }
    export function book(): Book
    export function page(): Page<Book>
    export function wide(): Wide
    declare const config: { readonly kind: string }
    export default config
  `)
  put(join(models,"index.mjs"),`
    export class Box {
      constructor(value) { this.value = value }
      get(key) { return this.value[key] }
      static create(value) { return new Box(value) }
    }
    export function shelf() { return {get next(){return this},find(k){return k==="id"?3:"Kotlin"}} }
    export function identifier(){ return {id:"primary"} }
    export function wrongId(){ return {id:"other"} }
    export function book() { return {id: 3,title: "Kotlin"} }
    export function page() { const current=book(); return {current,items:[current]} }
    export function wide() { return {child500:{value:"Kotlin"}} }
    export default {kind:"models"}
  `)
  const dir=join(root,"producer")
  const project=(base,name,dependencies)=> {
    put(join(base,"package.json"),{name,version:"1.0.0",type:"module",files:["dist"],
      exports:{".":{types:"./dist/"+name+".d.mts",import:"./dist/"+name+".mjs"}},
      dependencies:{[shared]:"0.0.1-2.5.0",...dependencies},
      kjs:{format:1,kotlin:"2.5.0",requires:["kotlin"],libraries:["./dist/"+name+".klib"]}})
    put(join(base,"kotlin.json"),{name,platform:["kotlin","es"],typescript:{fallback:"error"},
      compilerOptions:{freeCompilerArgs:["-Xir-per-module","-Xklib-relative-path-base="+base]},
      output:{type:"library",dir:"dist",includeKlib:true}})
  }
  project(dir,"books",{models:"1.0.0"})
  put(join(dir,"src/Books.kt"),`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package library
import npm.models.Book
import npm.models.Box
import npm.models.Page
import npm.models.Shelf
import npm.models.shelf
import npm.models.Id
import npm.models.WrongId
import npm.models.identifier
import npm.models.wrongId
import npm.models.Label
import npm.models.book
import npm.models.page
import npm.models.Wide
import npm.models.wide
import npm.models.default as config

class LibraryService {
    val state = shelf()
    val current = book()
}
@JsExport fun recursive():Shelf = shelf()
@JsExport fun primary():Id = identifier()
@JsExport fun other():WrongId = wrongId()
@JsExport fun acceptId(id:Id):String = id.id
@JsExport fun first(): Book = book()
@JsExport fun pageOfBooks(): Page<Book> = page()
@JsExport fun many(): Wide = wide()
@JsExport fun abbreviated(value: Label): Label = value
@JsExport fun box(): Box<Book> = Box.create(book())
@JsExport fun factory() = Box
@JsExport fun sharedList(): Any = arrayListOf(config.kind)
`)
  const build=await compileProject(dir)
  const [index]=projectionLibraries([build.klib])
  assert.equal(index.format,3)
  assert.doesNotMatch(JSON.stringify(index),/\.d\.mts:|\/Users\/|\/tmp\/|\.kjs\//)
  assert.ok(index.catalog)
  const wide=index.types.find(t=>t.tree[3]?.[2]?.[1]==="Wide")
  assert.equal(wide.tree[2].slice(2).filter(f=>f[0]==="pending" && f[3]?.[0]==="localField").length,501)
  const types=read(build.types)
  assert.match(types,/import\("models"\)\.Page<import\("models"\)\.Book>/)
  assert.match(types,/import\("models"\)\.Label/)
  assert.match(types,/typeof import\("models"\)\.Box/)
  assert.doesNotMatch(types,/jsinfer|row_|decl_|Shape_/)
  const packageFile=execFileSync("npm",["pack","--ignore-scripts","--silent","--pack-destination",root],{cwd:dir,encoding:"utf8"}).trim()
  const producer=join(npm,"books")
  mkdirSync(producer)
  await extract({file:join(root,packageFile),cwd:producer,strip:1})
  rmSync(dir,{force:true,recursive:true})
  const consumer=join(root,"consumer")
  project(consumer,"reader",{books:"1.0.0"})
  const check=join(consumer,"verify.mts")
  put(check,`import {recursive,primary,other,acceptId,first, pageOfBooks, abbreviated, box, factory} from "books"
const ok: number = recursive().next.next.find("id")
acceptId(primary())
// @ts-expect-error different opaque symbol
acceptId(other())
const title: string = pageOfBooks().items[0].title
const key: string = box().get("title")
const again: number = new (factory())(first()).get("id")
const label = abbreviated(first())
// @ts-expect-error omitted field
label.id
// @ts-expect-error readonly
first().id = 7
// @ts-expect-error unknown key
box().get("email")
`)
  const program=ts.createProgram([check],{module:ts.ModuleKind.NodeNext,target:ts.ScriptTarget.ES2022,types:[],strict:true,noEmit:true})
  const errors=ts.getPreEmitDiagnostics(program)
  assert.equal(errors.length,0,ts.formatDiagnostics(errors,{getCanonicalFileName:f=>f,getCurrentDirectory:()=>root,getNewLine:()=>"\n"}))
  const original=await import(pathToFileURL(join(producer,"dist/books.mjs")))
  assert.equal(original.box().get("title"),"Kotlin")
  const old=original.sharedList()
  assert.deepEqual([...old],["models"])
  // Start a fresh consumer with only the two KLIBs and JS model runtime.
  for (const file of [check,join(producer,"dist/books.mjs"),join(producer,"dist/books.d.mts"),join(models,"index.d.mts")])
    rmSync(file)
  assert(!existsSync(dir))
  const source=join(consumer,"src/Read.kt")
  const code=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import library.*

@JsExport fun checkStore(previous: Any): String {
    check(previous is ArrayList<*>)
    check(acceptId(primary())=="primary")
    val name:String=recursive().next.next.find("title")
    val id:Double=recursive().find("id")
    check(name=="Kotlin" && id==3.0)
    val x: String = box().get("title")
    val service = LibraryService()
    val state = service.state
    val fromProperty: String = state.next.find("title")
    check(fromProperty == x && service.state.find("id") == 3.0)
    service.current.title = "changed"
    check(service.current.title == "changed")
    val y: String = pageOfBooks().current.title
    val z: String = factory()(first()).get("title")
    val again: String = factory().create(first()).get("title")
    val lazy: String = many().child500.value
    return x+y+z+again+lazy
}

@JsExport fun appendAndReset(previous: Any): Any {
    check(previous is ArrayList<*> && previous.single() == "models")
    // The producer of this fixture stores strings. JS keeps the original
    // reference throughout the downstream Kotlin mutations.
    @Suppress("UNCHECKED_CAST")
    val rows = previous as ArrayList<String>
    rows.add("second")
    rows.clear()
    rows.add("after")
    return rows
}

@JsExport fun readBack(previous: Any): String {
    check(previous is ArrayList<*>)
    return previous.joinToString("/")
}
`
  put(source,code)
  const result=await compileProject(consumer)
  const loaded=await import(pathToFileURL(result.js))
  assert.equal(loaded.checkStore(old),"Kotlin".repeat(5))
  assert.ok(Array.isArray(old))
  assert.equal(loaded.appendAndReset(old),old)
  assert.deepEqual([...old],["after"])
  assert.equal(old.push("js"),2)
  assert.equal(loaded.readBack(old),"after/js")
  put(source,code+'\nfun badBrand() = acceptId(other())')
  await assert.rejects(compileProject(consumer),/mismatch|expected|incompatible/i)
  put(source,code+'\nfun badOverload() = recursive().next.find("missing")')
  await assert.rejects(compileProject(consumer),/TS2769|TS2345/)
  put(source,code+'\nfun bad() = box().get("email")')
  await assert.rejects(compileProject(consumer),/TS2345.*email/)
  put(source,code+'\nfun bad() { pageOfBooks().current.id = 5.0 }')
  await assert.rejects(compileProject(consumer),/cannot be reassigned|readonly/i)
  put(source,code+`
fun badProperties(service: LibraryService) {
    service.state.next.find("missing")
    service.current.email
    service.current.id = 4.0
}`)
  await assert.rejects(compileProject(consumer),error=>{
    for(const [index,pattern] of [/TS2769|TS2345/,/unresolved reference.*email/i,/cannot be reassigned|readonly/i].entries()){
      const line=code.split("\n").length+2+index
      assert.ok(error.message.split("\n").some(text=>text.includes("Read.kt:"+line+":") && pattern.test(text)),error.message)
    }
    return true
  })
})
