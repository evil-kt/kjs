import { linkedOutput } from "./linked-output.mjs"
import assert from "node:assert/strict"
import test from "node:test"
import {createRequire} from "node:module"
import {spawnSync} from "node:child_process"
import {dirname,join} from "node:path"
import {tmpdir} from "node:os"
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from "node:fs"
import {pathToFileURL} from "node:url"
import ts from "typescript"
import {compileProject} from "../tool/compile.mjs"
import {projectionLibraries} from "../tool/klib.mjs"

const read=file=>readFileSync(file,"utf8")
function fixture(t,options={}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-interop-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(path,content)=>{
    const file=join(root,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof content==="string"?content:JSON.stringify(content))
    return file
  }
  const config=extra=>put("kotlin.json",{name:"shelf",platform:["kotlin","es"],
    typescript:{fallback:"error"},output:{type:"library",dir:"dist",includeKlib:true},...options,...extra})
  put("package.json",{name:"shelf",type:options.compilerOptions?.moduleKind==="commonjs"?"commonjs":"module"})
  config()
  return {root,put,config,build:()=>compileProject(root)}
}

function check(file) {
  const program=ts.createProgram([file],{strict:true,noEmit:true,types:[],target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.NodeNext})
  const errors=ts.getPreEmitDiagnostics(program)
  assert.equal(errors.length,0,ts.formatDiagnostics(errors,{getCanonicalFileName:f=>f,getNewLine:()=>"\n",getCurrentDirectory:()=>dirname(file)}))
}

for(const moduleKind of ["es","commonjs"]) test(moduleKind+" projected properties, generic methods, automatic exports and data literals",async t=>{
  const {put,build}=fixture(t,{compilerOptions:{moduleKind},typescript:{fallback:'typescript'}})
  put("src/Shelf.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package demo
import dev.kjs.*
private var sequence = ""
private fun mark(value:String):String { sequence+=value;return value }
fun order()=sequence
fun current() = jsObject("title" to mark("a"),"title" to mark("b"),"meta" to jsObject("id" to 5))
@JsExport @JsSignature("""{(row:{id:number}): {value:number}; (row:{title:string}): {value:string}}""")
fun readField(row:dynamic):jsinfer = js("({value:row.id == null ? row.title : row.id})")
fun readTitle():String = readField(jsObject("title" to "ok")).value
@JsExport fun special():dynamic = jsObject("__proto__" to 4, "constructor" to 5, "toString" to 6)
@JsExport fun computed(key:String):dynamic = jsObject(key to 4)
@JsIgnore fun internalDetail()=4
fun overloaded(x:String)=x
@JsName("overloadedInt") fun overloaded(x:Int)=x
@JsExport val first = jsObject("id" to 2)
@JsExport var selected = first
@JsExport class Shelf {
  @JsName("name") val label = first
  var record = first
  fun value()=current()
  @JsSignature("<T>(x:T): {item:T}") fun wrap(x:dynamic):jsinfer = js("({item:x})")
}
@JsExport @JsSignature("<T>(...args: T[]): T[]") fun list(vararg args:dynamic):jsinfer = args.asDynamic()
fun checkWrap():String = Shelf().wrap("ok").item`)
  const result=await build()
  const esm=moduleKind==="es"
  const api=esm ? await import(pathToFileURL(result.js)) : createRequire(import.meta.url)(result.js).demo
  const code=linkedOutput(result.js)
  assert.match(code,/return \{__proto__: null, title:/)
  assert.equal(Object.getPrototypeOf(api.current()),null)
  assert.equal(api.order(),"ab")
  assert.equal(api.current().title,"b")
  assert.equal(api.order(),"abab")
  assert.equal(api.special().__proto__,4)
  assert.equal(api.computed("__proto__").__proto__,4)
  assert.equal(api.checkWrap(),"ok")
  assert.equal(api.readTitle(),"ok")
  assert.equal(api.readField({id:8}).value,8)
  assert.equal(api.internalDetail,undefined)
  assert.equal(api.overloaded("ok"),"ok")
  assert.equal(api.overloadedInt(2),2)
  assert.deepEqual(api.list(2,3),[2,3])
  assert.doesNotMatch(linkedOutput(result.types),/jsinfer|row_|decl_/)
  assert.ok(projectionLibraries([result.klib])[0].symbols.some(s=>s.kind==="property" && s.jsExport?.name==="name"))
  const first=esm?"api.first.get()":"api.first"
  check(put("consumer.mts",(esm?'import * as api from "./dist/shelf.mjs"':'import {demo as api} from "./dist/shelf.js"')+`
const shelf=new api.Shelf()
const id:number=shelf.name.id
shelf.record=${first}
const wrapped:string=shelf.wrap("text").item
const value:number=api.current().meta.id
const index:number=api.readField({id:8}).value
const text:string=api.readField({title:"hi"}).value
// @ts-expect-error invalid structure
api.readField({id:"x"})
const array:string[]=api.list("a","b")
${esm?"api.selected.set(shelf.record)":"api.selected=shelf.record"}
// @ts-expect-error incompatible write
shelf.record={id:"bad"}
// @ts-expect-error missing property
shelf.value().meta.email
// @ts-expect-error inferred generic
const invalid:number=shelf.wrap("text").item
`))
})

test("synchronous iteration is lazy, releases cursors and preserves verified collection identities",async t=>{
  const {put,build}=fixture(t)
  put("src/source.ts",`export function present<T>(xs:Iterable<T>):T {for(const x of xs) return x; throw Error("empty")}
export function rows(): Iterable<{title:string}> {return [{title:"Ada"}]}
export function numbers(): Iterator<number> {return [3,4].values()}`)
  put("src/Run.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class, kotlin.js.ExperimentalJsCollectionsApi::class)
import local.source.present
import local.source.rows
import local.source.numbers
import kotlin.js.collections.*
@JsExport fun run():String {
    val books = rows()
    val row:String = present(books).title
    val first:Double = numbers().asKotlinIterator().next()
    val name:String = present(sequenceOf("!").asJsIterable())
    var result = row
    for (item in books) result += item.title
    return result+first.toInt()+name
}
@JsExport fun take(x:JsIterable<String>):String = x.useElements { check(it.hasNext() && it.hasNext()); it.next() }
@JsExport fun fail(x:JsIterable<String>) { x.useElements { it.next(); error("stop") } }
@JsExport fun values(step:()->Unit,close:()->Unit): JsIterable<String?> =
    sequenceOf("a",null,"b").onEach { step() }.asJsIterable(close)
@JsExport fun identity(a:JsReadonlyArray<String>,m:JsReadonlyMap<String,String>,s:JsReadonlySet<String>):Boolean {
    val xs:List<String> = arrayListOf("a")
    val index:Map<String,String> = mutableMapOf("a" to "b")
    val names:Set<String> = mutableSetOf("a")
    val user = object : List<String> by xs {}
    check(user.nativeArrayOrNull()==null && user.asJsIterable().iterator().next()=="a")
    check(a.kotlinListOrNull()==null && m.kotlinMapOrNull()==null && s.kotlinSetOrNull()==null)
    return xs.nativeArrayOrNull()?.kotlinListOrNull()===xs && index.nativeMapOrNull()?.kotlinMapOrNull()===index &&
        names.nativeSetOrNull()?.kotlinSetOrNull()===names && xs.asJsIterable().asDynamic()===xs
}`)
  const result=await build()
  const api=await import(pathToFileURL(result.js))
  assert.equal(api.run(),"AdaAda3!")
  assert.equal(api.identity([],new Map(),new Set()),true)
  let pulled=0,closed=0
  function* source() {try {pulled++;yield "abc";pulled++;yield "next"} finally {closed++}}
  assert.equal(api.take(source()),"abc")
  assert.throws(()=>api.fail(source()),/stop/)
  assert.deepEqual([pulled,closed],[2,2])
  const iterable=api.values(()=>pulled++,()=>closed++)
  assert.deepEqual([pulled,closed],[2,2])
  for(const item of iterable) {assert.equal(item,"a");break}
  assert.deepEqual([pulled,closed],[3,3])
  const cursor=iterable[Symbol.iterator]()
  assert.deepEqual([...cursor],["a",null,"b"])
  cursor.return()
  assert.deepEqual([pulled,closed],[6,4])
  check(put("verify.mts",`import {values,take} from "./dist/shelf.mjs"
for (const x of values(()=>{},()=>{})) x?.toLowerCase()
take(new Set(["s"]))
// @ts-expect-error protocol item type
take(new Set([4]))`))
  put("src/Bad.kt","import local.source.rows\nfun bad() = rows().iterator().next().email")
  await assert.rejects(build,/email/)
})

for (const direct of [false,true]) test("local cycle keeps Kotlin Book identity with "+(direct?"direct":"virtual")+" imports",async t=>{
  const {build,put}=fixture(t,{compilerOptions:{freeCompilerArgs:direct?[]:["-Xir-per-module"]}})
  const module=direct?"./Book.kt":"virtual:kotlin"
  const api=`import {Book as Title} from "${module}"
export function rename(book:Title):Title {book.title+="!";return book}
export function create(title:string):Title {return new Title(title)}`
  put("src/api.ts",api)
  put("src/Book.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package demo
import local.api.create
import local.api.rename
@JsExport class Book(var title:String)
@JsExport fun run():String {
    val book:Book = create("Ada")
    val updated:Book = rename(book)
    check(updated === book)
    return updated.title
}`)
  const result=await build()
  assert.equal((await import(pathToFileURL(result.js))).run(),"Ada!")
  const before=linkedOutput(result.js)
  put("src/api.ts",api.replace("book.title","book.email"))
  await assert.rejects(build(),e=>/api\.ts/.test(e.message) && /Book\.kt/.test(e.message) && /email/.test(e.message))
  assert.equal(linkedOutput(result.js),before)
  put("src/api.ts",api)
  put("src/Bad.kt",'import local.api.rename\nfun bad() = rename("not a Book")')
  await assert.rejects(build,/TS2345/)
})

test("enums and callable indexed values use one declaration graph with platform globals",async t=>{
  const {put,build}=fixture(t,{bindings:{globals:["catalog"]},typescript:{types:["./src/env.d.ts"],fallback:"error"}})
  put("src/env.d.ts",`declare const catalog: {resolve<T>(value:T):T; readonly current:{title:string}}`)
  put("src/books.ts",`export enum Genre { Fiction="book", Biography="life" }
export enum Kind { Fiction="book", Biography="life" }
export function select(g:Genre):string {return g}
export const byId:{[id:string]:string}={one:"Ada"}
export const query=Object.assign((x:string)=>x+"!",{mode:"test"})`)
  put("src/Main.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import local.books.*
import dev.kjs.globals.catalog
@JsExport fun run():String {
    val kind:Genre = Genre.Fiction
    val title:String = catalog.resolve(catalog.current.title)
    val answer:String = query(byId["one"])
    byId["two"] = answer
    return select(kind)+":"+title+":"+query.mode+":"+byId["two"]
}`)
  const result=await build()
  globalThis.catalog={current:{title:"JS"},resolve:x=>x}
  try {assert.equal((await import(pathToFileURL(result.js))).run(),"book:JS:test:Ada!")}
  finally {delete globalThis.catalog}
  put("src/Invalid.kt",`import local.books.*
import dev.kjs.globals.catalog
fun badEnum() = select(Kind.Fiction)
fun badGlobal() = catalog.current.email
fun badIndex() { byId["one"]=4 }`)
  await assert.rejects(build(),e=>/email/.test(e.message) && /select\(Kind/.test(e.message) && /byId/.test(e.message))
})

test("npm export conditions select matching declarations and runtime per host",async t=>{
  const {root,config,build,put}=fixture(t)
  put("package.json",{name:"shelf",type:"module",dependencies:{catalog:"1.0.0"}})
  const conditions={}
  for (const name of ["bun","node","browser"]) {
    conditions[name]={types:"./"+name+".d.ts",default:"./"+name+".js"}
    put("node_modules/catalog/"+name+".js",`export function host(){return {${name}:"${name}"}}`)
    put("node_modules/catalog/"+name+".d.ts",`export function host():{${name}:string}`)
  }
  put("node_modules/catalog/package.json",{name:"catalog",version:"1.0.0",type:"module",exports:{"./env":conditions}})
  for(const name of ["node","bun","browser"]) {
    config({platform:name})
    put("src/Host.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import npm.catalog.env.host
@JsExport fun read():String = host().${name}`)
    const result=await build()
    if(name==="node") assert.equal((await import(pathToFileURL(result.js))).read(),"node")
    if(name==="bun") {
      const run=spawnSync("bun",["-e",'import { read } from "./dist/shelf.mjs"; console.log(read())'],{cwd:root,encoding:"utf8"})
      if (run.error?.code==="ENOENT") t.diagnostic("Bun executable unavailable, declaration check only")
      else { assert.equal(run.status,0,run.stderr); assert.equal(run.stdout.trim(),"bun") }
    }
  }
  config({platform:["node","bun"]})
  await assert.rejects(build(),/Host.kt.*Conflicting runtime entries.*node\.js.*bun\.js/)
})

test("runtime conversion decisions preserve Kotlin semantics at the plain JS boundary",async t=>{
  const {put,build}=fixture(t)
  put("src/Values.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
@JsExport class Book(val title:String)
@JsExport fun pair():Pair<String, Int> = "Ada" to 7
@JsExport fun regex():Any = Regex("Ada",RegexOption.IGNORE_CASE)
@JsExport fun matches(text:String) = Regex("Ada",RegexOption.IGNORE_CASE).matches(text)
@JsExport fun problem():Any = IllegalArgumentException("bad")
@JsExport fun isError(value:Any) = value is Throwable
@JsExport fun constructorOfBook():dynamic = Book::class.js
@JsExport fun typeOfBook():Any = Book::class
@JsExport fun exact():Any = Long.MAX_VALUE
@JsExport fun parse(value:String):String = value.toLong().toString()
@JsExport fun overflow():String = (parse("9223372036854775807").toLong()+1L).toString()`)
  const api=await import(pathToFileURL((await build()).js))
  const pair=api.pair()
  assert.equal(Array.isArray(pair),false)
  assert.deepEqual([pair.first,pair.second],["Ada",7])
  assert.equal(api.regex() instanceof RegExp,false)
  assert.equal(api.matches("Ada Lovelace"),false)
  assert.equal(/Ada/i.test("Ada Lovelace"),true)
  assert.ok(api.problem() instanceof Error)
  assert.equal(api.isError(new Error()),true)
  assert.equal(api.constructorOfBook(),api.Book)
  assert.notEqual(api.typeOfBook(),api.Book)
  const max=(1n<<63n)-1n
  assert.equal(BigInt(api.exact().toString()),max)
  assert.equal(api.parse(max.toString()),max.toString())
  assert.equal(api.overflow(),BigInt.asIntN(64,max+1n).toString())
  assert.throws(()=>api.parse((max+1n).toString()))
})

test("optional arguments and own fields survive a JS to Kotlin callback round trip",async t=>{
  const {put,build}=fixture(t)
  put("src/Options.kt",`
import kotlin.js.undefined

fun <T> sameArgument(value: T): T = value
fun defaultTitle(value: String? = "untitled"): String? = value
fun forwardTitle(host: dynamic, props: dynamic): dynamic {
    val key = "title"
    return if (js("Object.hasOwn")(props,key) as Boolean) host.change(props.title)
        else host.change()
}
fun assignTitle(props: dynamic, explicit: Boolean): dynamic {
    if (explicit) props.title = undefined else props.title = null
    return props
}
`)
  const compiled=await build()
  const api=await import(pathToFileURL(compiled.js))
  const host={
    change(value="untitled"){return [this===host,arguments.length,value]}
  }
  for(const props of [{},{title:undefined},{title:null},{title:"books"}]){
    const before=JSON.stringify(props)
    const own=Object.hasOwn(props,"title")
    const same=api.sameArgument(props)
    assert.equal(same,props)
    assert.equal(Object.hasOwn(same,"title"),own)
    assert.deepEqual(api.forwardTitle(host,same),own?host.change(props.title):host.change())
    assert.equal(JSON.stringify(same),before)
    assert.equal(api.sameArgument(props.title),props.title)
  }
  const props={}
  assert.equal(api.assignTitle(props,true),props)
  assert.ok(Object.hasOwn(props,"title"))
  assert.equal(props.title,undefined)
  assert.equal(JSON.stringify(props),"{}")
  api.assignTitle(props,false)
  assert.equal(JSON.stringify(props),'{"title":null}')
  assert.equal(api.defaultTitle(),"untitled")
  assert.equal(api.defaultTitle(undefined),"untitled")
  assert.equal(api.defaultTitle(null),null)
  assert.equal(api.defaultTitle(""),"")
  const source=put("dist/read-options.mts",`import {sameArgument,defaultTitle} from "./${compiled.js.split(/[\\/]/).pop()}"
const missing=sameArgument<{title?:string}>({})
const present=sameArgument({title:undefined})
const value:undefined=present.title
defaultTitle()
defaultTitle(undefined)
defaultTitle(null)
// @ts-expect-error arguments retain the Kotlin string constraint
defaultTitle(42)
`)
  check(source)
})
