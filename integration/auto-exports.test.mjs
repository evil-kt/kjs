import { linkedOutput } from "./linked-output.mjs"
import assert from "node:assert/strict"
import test from "node:test"
import {mkdtempSync,readFileSync,writeFileSync,cpSync,realpathSync,rmSync,mkdirSync} from "node:fs"
import {dirname,join} from "node:path"
import {pathToFileURL} from "node:url"
import {tmpdir} from "node:os"
import {compileProject} from "../tool/compile.mjs"
import {developmentSession} from "../tool/index.mjs"

function fixture(t,options={}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-public-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  function put(name,text) {
    const file=join(root,name)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof text==="string"?text:JSON.stringify(text))
    return file
  }
  put("package.json",{name:"books",type:"module"})
  put("kotlin.json",{name:"books",platform:["kotlin","es"],...options})
  return {root,put,build:()=>compileProject(root)}
}

const book=`package shelf
import dev.kjs.JsIgnore as Hide
import dev.kjs.jsObject

data class Book(val id:Int,var title:String) {
    @Hide val secret = "internal"
    @Hide fun audit() = secret
    internal fun system() = 3
    fun caption(prefix:String = "") = prefix + title
    suspend fun update(value:String) { title = value }
}
interface Row { val id:Int }
enum class Style { Normal, Deleted }
object Factory {
  fun first() = Book(1,"one")
  fun info() = jsObject("title" to "one")
  val record = jsObject("id" to 1)
  @Hide fun hiddenMethod()=42
}
class Shelf {
  class Nested { fun info()=jsObject("count" to 7) }
}
class RowInput(val value: dev.kjs.jsinfer)
class Secondary {
  val title:String
  constructor(title:String) {this.title=title}
}
class Box<T>(val value:T)
class User(@Hide val id:String,val name:String)
private fun privateApi() = "private"
internal fun internalApi() = "internal"
@Hide fun helper() = "hidden"
@Hide val secret = "hidden"
@Hide class Hidden
@JsName("display") fun label(book:Book) = book.caption()
fun <T> identity(input:T):T = input
fun String.decorate() = this+"!"
fun metadata() = jsObject("title" to Factory.first().title)
suspend fun load() = Factory.first()
suspend fun save() {}
val first = Book(4,"four")
var current = "current"
inline fun <reified T> token() = T::class
`
for (const version of ["2.4.21","2.5.0"]) test("default JS surface and opt-outs on Kotlin "+version,async t=>{
  const {put,build}=fixture(t,{compilerOptions:{version}})
  put("src/Book.kt",book)
  put("src/Internal.kt",`@file:dev.kjs.JsIgnore
@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package shelf
fun local()=helper()
@JsExport fun selected()=local()`)
  put("src/Legacy.kt",`@file:dev.kjs.JsAutoExport
package shelf
fun legacy()=123`)
  put("src/use.ts",`import {Book,Row,User,Box,Style,Factory,RowInput,Secondary,Shelf,first,current,load,save,identity,metadata,display,selected,legacy} from "virtual:kotlin"
const book:Book = Factory.getInstance().first()
const titleFromObject:string=Factory.getInstance().info().title
const idFromObject:number=Factory.getInstance().record.id
const nested:number=new Shelf.Nested().info().count
const input:unknown=new RowInput({id:1}).value
const secondary:string=Secondary.new_Secondary("ok").title
// @ts-expect-error unknown property on the object result
Factory.getInstance().info().email
const value:Promise<Book> = load()
const done:Promise<void> = save()
const name:string=identity(new Box(display(book))).value
const title:string=metadata().title
const id:number=first.get().id
current.set("title")
selected()
legacy()
// @ts-expect-error ignored member
book.audit()
// @ts-expect-error hidden constructor property
new User("id","name").id
// @ts-expect-error ignored property
book.secret
// @ts-expect-error type-only interface
new Row()
// @ts-expect-error unexported top-level
import {helper} from "virtual:kotlin"
// @ts-expect-error generic result is string
const mismatch:number=identity("test")
`)
  const result=await build()
  const api=await import(pathToFileURL(result.js))
  const dts=linkedOutput(result.types)
  assert.match(dts,/interface Row/)
  assert.doesNotMatch(dts,/\b(hidden|helper|local|secret|audit|token|internalApi|privateApi|jsinfer)\b/)
  for(const key of ["helper","secret","Hidden","internalApi","privateApi","local","token","label","Row"])
    assert.ok(!(key in api),key)
  const row=new api.Book(1,"one")
  assert.equal(row.caption(),"one")
  assert.equal(row.secret,undefined)
  assert.equal(row.audit,undefined)
  assert.equal(row.system,undefined)
  assert.equal(new api.User("1","Ada").id,undefined)
  assert.equal(api.identity(row),row)
  assert.equal(await row.update("changed"),undefined)
  assert.equal(api.display(row),"changed")
  assert.ok(await api.load() instanceof api.Book)
  assert.equal(await api.save(),undefined)
  assert.equal(api.first.get().id,4)
  api.current.set("updated")
  assert.equal(api.current.get(),"updated")
  assert.equal(api.decorate("book"),"book!")
  assert.equal(api.metadata().title,"one")
  assert.equal(api.selected(),"hidden")
  assert.equal(api.legacy(),123)
  assert.equal(api.Factory.getInstance().hiddenMethod,undefined)
  assert.equal(api.Factory.getInstance().info().title,"one")
  assert.equal(api.Factory.getInstance().record.id,1)
  assert.equal(new api.Shelf.Nested().info().count,7)
  assert.equal(api.Secondary.new_Secondary("JS").title,"JS")
})

test("an npm producer does not re-export its automatic JS API from a KLIB consumer",async t=>{
  // Keep the producer's own ESM URLs distinct from the downstream
  // link of its KLIB. Entry query strings do not refresh nested imports.
  const {build,put,root}=fixture(t,{output:{type:"library",dir:"producer-dist"}})
  put("src/Producer.kt",`package lib
class Entry(val title:String)
fun read() = Entry("library")
fun unused()=99
@JsName("autoLabel") fun label()="internal to the consuming JS module"
@dev.kjs.JsIgnore fun hidden()="hidden"
fun info()=dev.kjs.jsObject("title" to read().title)
suspend fun write() {}
val id=8`)
  put("src/Visible.kt",`@file:dev.kjs.JsIgnore
@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package lib
@JsExport @JsName("explicitLabel") fun visible()="explicit"
fun localOnly()=9`)
  const source=await build()
  const producer=await import(pathToFileURL(join(root,"producer-dist/books.mjs")))
  assert.equal(producer.info().title,"library")
  assert.equal(producer.unused(),99)
  assert.equal(producer.autoLabel(),"internal to the consuming JS module")
  assert.equal(producer.explicitLabel(),"explicit")
  assert.equal(producer.hidden,undefined)
  assert.equal(producer.localOnly,undefined)
  put("node_modules/model/package.json",{name:"model",version:"1.0.0",kjs:{format:1,libraries:["./model.klib"]}})
  cpSync(source.klib,join(root,"node_modules/model/model.klib"))
  put("package.json",{name:"consumer",type:"module",dependencies:{model:"1.0.0"}})
  const sourceFile=put("app/Read.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package app
@JsExport @JsName("currentLabel") fun label()=lib.visible()
@dev.kjs.JsIgnore fun hidden()=lib.hidden()
fun read()=lib.read().title + lib.id
fun info()=lib.info()
suspend fun save()=lib.write()`)
  for (const perFile of [false,true]) {
    put("kotlin.json",{name:"app",include:["app/*.kt"],platform:["kotlin","es"],
      compilerOptions:{freeCompilerArgs:perFile?[]:["-Xir-per-module"]}})
    const target=await build()
    const api=await import(pathToFileURL(target.js).href+"?files="+perFile)
    assert.deepEqual(Object.keys(api).sort(),["currentLabel","info","read","save"])
    assert.equal(api.currentLabel(),"explicit")
    assert.equal(api.read(),"library8")
    assert.equal(api.info().title,"library")
    assert.equal(await api.save(),undefined)
    const declarations=linkedOutput(target.types)
    assert.match(declarations,/\bcurrentLabel\b/)
    assert.doesNotMatch(declarations,/\b(unused|autoLabel|hidden|localOnly|write|Entry|id|jsinfer)\b/)
  }
  put("kotlin.json",{name:"app",include:["app/*.kt"],platform:"browser"})
  const session=developmentSession(root)
  t.after(()=>session.close())
  const first=await session.build()
  const entry=await import(pathToFileURL(first.js))
  assert.deepEqual(Object.keys(entry).sort(),["currentLabel","info","read","save"])
  assert.equal(entry.currentLabel(),"explicit")
  const before=linkedOutput(first.types)
  put("app/Read.kt",readFileSync(sourceFile,"utf8").replace("+ lib.id",'+ "-" + lib.id'))
  const edit=await session.build()
  assert.equal(edit.stats.backend,"resident")
  assert.deepEqual(edit.stats.files,["Read.kt"])
  assert.equal(linkedOutput(edit.types),before)
  assert.doesNotMatch(before,/\b(unused|autoLabel|hidden|localOnly|write|Entry|id|jsinfer)\b/)
})

test("a per-file development session publishes public additions, hiding, signatures and rollback",async t=>{
  const {root,put}=fixture(t,{platform:"browser",compilerOptions:{freeCompilerArgs:["-Xir-per-file"]}})
  const initial="package lib\nfun name():String = \"Ada\""
  put("src/Name.kt",initial)
  const use='import {name} from "./Name.kt"\nconst result:string=name()'
  put("src/use.ts",use)
  const session=developmentSession(root)
  t.after(()=>session.close())
  const first=await session.build()
  const types=join(root,".kjs/dev/kotlin_books/lib/Name.export.d.mts")
  const previous=readFileSync(types,"utf8")
  assert.match(previous,/function name\(\): string/)
  put("src/Name.kt",initial+'\nfun age():Int = 7')
  const added=await session.build()
  assert.match(readFileSync(types,"utf8"),/function age\(\): number/)
  assert.equal(added.stats.fir,"resident")
  put("src/Name.kt",initial+'\n@dev.kjs.JsIgnore fun age():Int = 7')
  const optOut=await session.build()
  assert.equal(optOut.stats.fir,"resident")
  assert.equal(optOut.stats.backend,"resident")
  assert.equal(readFileSync(types,"utf8"),previous)
  put("src/Name.kt",initial+'\nfun age():Int = 7')
  assert.equal((await session.build()).stats.fir,"resident")
  put("src/Name.kt",initial.replace("fun name","@dev.kjs.JsIgnore fun name")+'\nfun age():Int = 7')
  await assert.rejects(session.build(),/TS2305|TS2724/)
  assert.match(readFileSync(types,"utf8"),/function name/)
  put("src/use.ts",'import {age} from "./Name.kt"\nconst years:number=age()')
  const hidden=await session.build()
  assert.equal(hidden.stats.mode,"typescript")
  assert.doesNotMatch(readFileSync(types,"utf8"),/function name/)
  put("src/use.ts",use)
  put("src/Name.kt",initial)
  await session.build()
  assert.equal(readFileSync(types,"utf8"),previous)
  assert.ok(readFileSync(first.types,"utf8").includes("Name.export"))
})

test("member overloads cannot silently replace one another on the JS prototype",async t=>{
  const {put,build}=fixture(t)
  const source=`class Formatter {
    fun render(value: Int) = value + 1
    fun render(value: String) = value + "!"
}`
  put("src/Formatter.kt",source)
  await assert.rejects(build(),/Formatter\.kt:3:5:.*conflicting JavaScript export 'render'.*@JsName.*@JsIgnore/i)
  put("src/Formatter.kt",source.replace("fun render(value: Int)",'@JsName("renderInt") fun render(value: Int)'))
  const m=await import(pathToFileURL((await build()).js))
  const f=new m.Formatter()
  assert.equal(f.renderInt(1),2)
  assert.equal(f.render("ok"),"ok!")
})
