import { linkedOutput } from "./linked-output.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import {copyFileSync,cpSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {dirname,join} from "node:path"
import {pathToFileURL} from "node:url"
import ts from "typescript"
import {compileProject} from "../tool/compile.mjs"

const read=path=>readFileSync(path,"utf8")
function project(t,name) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs native "+name+"-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(name,value)=>{
    const path=join(root,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof value==="string"?value:JSON.stringify(value))
    return path
  }
  const config=(extra={})=>put("kotlin.json",{name,platform:["kotlin","es"],typescript:{fallback:"error"},
    output:{type:"library",dir:"dist",includeKlib:true},...extra})
  put("package.json",{name,type:"module",private:true})
  config()
  return {root,put,config,build:()=>compileProject(root)}
}

function verifyTs(file,expected) {
  const program=ts.createProgram([file],{strict:true,noEmit:true,types:[],target:ts.ScriptTarget.ES2022,
    module:ts.ModuleKind.NodeNext,moduleResolution:ts.ModuleResolutionKind.NodeNext})
  const diagnostics=ts.getPreEmitDiagnostics(program)
  assert.deepEqual(diagnostics.map(d=>d.code),expected,ts.formatDiagnostics(diagnostics,{
    getCurrentDirectory:()=>dirname(file),getCanonicalFileName:p=>p,getNewLine:()=>"\n"}))
}

test("Kotlin/JS mixed collections are native and preserve JS and Kotlin types with no checker fallback",async t=>{
  const {root,put,build}=project(t,"collections")
  cpSync(join(import.meta.dirname,"../examples/native-collections/src"),join(root,"src"),{recursive:true})
  put("src/ops.ts",`
    export function identity<T>(value:T):T { return value }
    export function has<T>(set:ReadonlySet<T>, item:T):boolean { return set.has(item) }
    export function fill(data:{readonly counts:Map<string,number>, readonly labels:Set<string>}) {
      data.counts.set("js",52)
      data.labels.add("js")
    }
    export function source(){return {labels:new Set(["ts"]),counts:new Map([["ts",90]])}}
    export function readNested(value:ReadonlyMap<string,Set<string>>) { value.get("js")!.add("new") }
    export function writeNested(value:Map<string,Set<string>>) { value.set("js",new Set()) }
    export function replace(data:{counts:Map<string,number>}) { data.counts=new Map() }
    export function same(a:any, b:any):boolean { return a===b }
    export function sum(map:ReadonlyMap<string,number>):number { return [...map.values()].reduce((a,b)=>a+b,0) }
    export function makeTags():Set<string> { return new Set(["a"]) }
    export const snapshot = new Map<string,string>([["a","first"]])
    export { snapshot as saved }
    export function register(map: Map<string, {readonly title:string}>) { map.set("x",{title:"JS"}) }
    export function read(map: ReadonlyMap<string, {readonly title:string}>) { return map.get("kt")!.title }
    export function entry<T>(value:T):T extends ReadonlyMap<infer K,infer V> ? V : T extends ReadonlySet<infer E> ? E : T {
      return (value instanceof Map || value instanceof Set ? value.values().next().value : value) as any
    }
    export function lookup<K,V>(map:ReadonlyMap<K,V>, key:K):V { return map.get(key)! }
    export function which(map:Map<string,number>):number
    export function which(map:ReadonlyMap<string,number>):string
    export function which(map:ReadonlyMap<string,number>):number|string { return map.size }
  `)
  put("src/local.ts",`
    export interface Map<K,V> { key:K; other:V }
    export function localMap(): Map<string,boolean> { return {key:"book",other:true} }
  `)
  const header=`@file:OptIn(kotlin.js.ExperimentalJsCollectionsApi::class,kotlin.js.ExperimentalJsExport::class)
import local.catalog.*
import local.ops.*
import local.local.localMap
data class Record(val title:String)
class State {
    var counts=hashMapOf("kt" to 2.0)
    val labels=mutableSetOf("kt")
}
private fun <T> relay(x:T):T=x
class Foreign<K,V>(val items:MutableMap<K,V>):MutableMap<K,V> by items
`
  put("src/Check.kt",header+`
@JsExport fun grouped() = mutableMapOf("kt" to mutableSetOf("language"))
@JsExport fun immutable() = mapOf("kt" to setOf("language"))
@JsExport fun verify(){
    check(snapshot===saved && saved["a"]=="first")
    val data=State()
    fill(data)
    check(data.counts["js"]==52.0 && "js" in data.labels)
    val raw=source()
    check(raw.labels.has("ts") && raw.counts["ts"]==90.0)
    val nested=mutableMapOf("js" to mutableSetOf("one"))
    readNested(nested)
    readNested(relay(nested))
    val nullable=if (nested.isNotEmpty()) mutableSetOf("one") else null
    val held=mutableMapOf("js" to nullable!!)
    readNested(held)
    check("new" in nullable)
    check("new" in nested.getValue("js"))
    val fixed=mapOf("kt" to 2)
    val value:Int=lookup(fixed,"kt")
    check(value==2 && sum(fixed)==2.0 && sum(emptyMap<String,Int>())==0.0)
    check(sum(buildMap { put("kt",5) })==5.0)
    check(sum(listOf("kt" to 6).toMap())==6.0)
    check(has(listOf("kt").toSet(),"kt") && has(buildSet { add("kt") },"kt"))
    val books = hashMapOf("kt" to Record("abc"))
    check(read(books)=="abc" && lookup(books,"kt")===books["kt"])
    val typed:Record=entry(books)
    val tag:String=entry(setOf("kt"))
    check(typed===books["kt"] && tag=="kt" && entry("text")=="text")
    val counts=mutableMapOf("kt" to 1.0)
    val tags=mutableSetOf("kotlin")
    check(same(identity(tags),tags) && same(identity(counts),counts))
    addToShelf(identity(counts),relay(tags))
    check(counts.size==2 && "javascript" in tags)
    addToShelf(linkedMapOf("kt" to 1.0),linkedSetOf("kotlin"))
    addToShelf(hashMapOf("kt" to 1.0),hashSetOf("kotlin"))
    addToShelf(mutableMapOf("kt" to 1.0),mutableSetOf("kotlin"))
    addToShelf(counts.asJsMapView(),tags.asJsSetView())
    val other = localMap()
    check(other.other && other.key=="book")
    val tsMap = books()
    val first = tsMap["kt"]!!
    check(first.title=="Kotlin" && "kt" in tsMap && tsMap["missing"]==null)
    check(tsMap.set("copy",first).has("copy"))
    var titles=""
    tsMap.forEach { book, _ -> titles += book.title }
    check(titles=="KotlinKotlin" && tsMap.entries().next().key=="kt")
    check(tsMap.keys().next()=="kt" && tsMap.values().next()===first)
    check(tsMap.delete("kt"))
    tsMap.clear()
    check(tsMap.size==0)
    val labels=makeTags()
    check(labels.add("b").add("c").has("b") && labels.delete("b"))
    check(labels.entries().next().first=="a" && labels.values().next()=="a")
    var log=""
    for (s in labels) log+=s
    check(log=="ac")
    labels.clear()
    check(labels.size==0)
}
fun overloads() {
    val a: Double = which(pageCounts())
    val b: String = which(mapOf("a" to 1.0))
}
`)
  const result=await build()
  const mod=await import(pathToFileURL(result.js))
  mod.verify()
  assert.equal(mod.readingList().get("js").title,"JavaScript (90)")
  assert.equal(mod.readingList().get("js").title,"JavaScript (90)")
  const dts=linkedOutput(result.types)
  assert.match(dts,/KtMutableMap<string, number> & Map<string, number>/)
  assert.match(dts,/KtMutableSet<string> & Set<string>/)
  assert.match(dts,/readingList\(\): Map<string, Book>/)
  assert.doesNotMatch(dts,/jsinfer|row_[a-f0-9]+/)
  const imports='import {pageCounts, labels, defaults, languages, readingList, grouped, immutable} from "./dist/collections.mjs"\n'
  verifyTs(put("consumer.mts",imports+`
    const m:Map<string,number> = pageCounts()
    const x:number|undefined=m.set("kt",1).get("kt")
    const s:Set<string> = labels()
    const same:typeof s = s.add("ok")
    const title:string = readingList().get("kt")!.title
    readingList().get("kt")!.title=title.toUpperCase()
    defaults().get("ok")
    languages().has("java")
    grouped().get("kt")!.add("book")
    immutable().get("kt")!.has("book")
  `),[])
  verifyTs(put("errors.mts",imports+`
    pageCounts().set("kt","wrong")
    labels().add(1)
    defaults().set("wrong","bad")
    languages().delete("java")
    readingList().get("js")!.id=3
    readingList().get("js")!.email
    grouped().set("kt",new Set(["wrong"]))
    immutable().get("kt")!.add("bad")
  `),[2345,2345,2339,2339,2540,2339,2345,2339])
  const failures=[
    ['addToShelf(mapOf("a" to 1.0),s)',/TS2345.*ReadonlyMap/],
    ['addToShelf(m,setOf("a"))',/TS2345.*ReadonlySet/],
    ['addToShelf(hashMapOf("a" to 1),s)',/TS2345.*Kotlin Int/],
    ['addToShelf(m,mutableSetOf(4))',/TS2345.*Set/],
    ['addToShelf(unknown,s)',/TS2345.*native JS storage/],
    ['addToShelf(foreign,s)',/TS2345.*native JS storage/],
    ['addToShelf(if(flag) m else unknown,s)',/TS2345.*native JS storage/],
    ['readNested(mutableMapOf("js" to if(flag) s else foreignSet))',/MutableSet|native JS storage/],
    ['addToShelf(m,m.keys)',/TS2345.*native JS storage/],
    ['replace(State())',/TS2345/],
    ['writeNested(mutableMapOf("js" to mutableSetOf("one")))',/TS2345.*Kotlin MutableSet/],
    ['register(hashMapOf("x" to Record("one")))',/TS2345/],
    ['raw["x"]=3.0',/argument type mismatch/i],
    ['raw.get(2)',/Int.*String/],
    ['raw["kt"]!!.email',/unresolved reference .*email.*raw/i],
    ['featured.add("x")',/unresolved reference .*add/i],
    ['byShelf().clear()',/unresolved reference .*clear/i],
    ['byShelf()["one"]!!.delete("kt")',/unresolved reference .*delete/i],
    ['makeTags().add(4)',/Int.*String/],
    ['localMap().has("kt")',/unresolved reference .*has/i]
  ]
  const prefix=header.slice(0,header.indexOf("data class Record"))+`
fun bad(unknown:MutableMap<String,Double>, foreign:Foreign<String,Double>, flag:Boolean, foreignSet:MutableSet<String>) {
    val m=pageCounts()
    val s=labels()
    val raw=books()
`
  put("src/Bad.kt",prefix+failures.map(([text])=>"    "+text).join("\n")+"\n}")
  await assert.rejects(build(),err=>{
    const errors=err.message.split("\n").filter(s=>s.includes("Bad.kt:") && s.includes("error:"))
    for(const [n,[input,expected]] of failures.entries()){
      const line=prefix.split("\n").length+n
      assert.ok(errors.some(s=>s.includes("Bad.kt:"+line+":") && expected.test(s)),input+"\n"+err.message)
    }
    assert.equal(errors.length,failures.length,err.message)
    assert.doesNotMatch(err.message,/needs TypeScript|exception:/i)
    return true
  })
})

test("the real TS checker preserves readonly Map/Set, native returns and nested records",async t=>{
  const {put,config,build}=project(t,"fallback")
  config({typescript:{fallback:"typescript"}})
  put("src/api.ts",`
    export function first(input:ReadonlyMap<string,number>):number{return input.get("kt")!}
    export function mutate(input:Set<string>, map:Map<string,number>){input.add("changed");map.set("new",3)}
    export function make(){return new Map<string,{labels:ReadonlySet<string>}>([["kt",{labels:new Set(["ok"])}]])}
  `)
  const source=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import local.api.*
@JsExport fun checkProjection():Boolean {
    val m=mutableMapOf("kt" to 2.0)
    val s=mutableSetOf("ok")
    mutate(s,m)
    return first(m)==2.0 && make()["kt"]!!.labels.has("ok") && "changed" in s && m["new"]==3.0
}
`
  put("src/Use.kt",source)
  const saved=process.env.KJS_INFERENCE_MODE
  try {
    process.env.KJS_INFERENCE_MODE="checker"
    const linked=await build()
    assert.equal((await import(pathToFileURL(linked.js))).checkProjection(),true)
    put("src/Use.kt",source+`
fun bad() {
    mutate(setOf("a"),mutableMapOf("key" to 1.0))
    mutate(mutableSetOf("a"),mapOf("key" to 1.0))
}`)
    await assert.rejects(build(),e=>/TS2345.*ReadonlySet/.test(e.message)&&/TS2345.*ReadonlyMap/.test(e.message))
  } finally {
    if(saved===undefined) delete process.env.KJS_INFERENCE_MODE
    else process.env.KJS_INFERENCE_MODE=saved
  }
})

test("Vue reactive, ref and readonly on Kotlin collections stay local, including nested factories",async t=>{
  const base=join(import.meta.dirname,"../.kjs")
  mkdirSync(base,{recursive:true})
  const root=mkdtempSync(join(base,"vue-collections-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,"src"))
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"native-vue",type:"module",dependencies:{vue:"3.5.44"}}))
  writeFileSync(join(root,"kotlin.json"),JSON.stringify({name:"maps",platform:"browser",typescript:{fallback:"error"},
    output:{type:"library",dir:"dist"}}))
  const input=join(root,"src/VueCollections.kt")
  const source=read(join(import.meta.dirname,"native/VueCollections.kt"))
  writeFileSync(input,source)
  const log=join(root,"trace.tsv")
  const prior=process.env.KJS_INFERENCE_TRACE
  process.env.KJS_INFERENCE_TRACE=log
  t.after(()=>{if (prior===undefined) delete process.env.KJS_INFERENCE_TRACE; else process.env.KJS_INFERENCE_TRACE=prior})
  const built=await compileProject(root)
  const records=read(log).trim().split("\n").map(s=>s.split("\t"))
  assert.ok(records.every(r=>["local","cache"].includes(r[1])))
  for(const [name,kind] of [["reactive","jsMap"],["reactive","jsSet"],["readonly","readonlyMap"],
    ["readonly","readonlySet"],["toRaw","jsMap"],["ref","shape"]])
    assert(records.some(r=>r[2].endsWith("."+name)&&r[4]===kind),name+" "+kind)
  ;(await import(pathToFileURL(built.js))).verifyVueCollections()
  writeFileSync(input,source+`
fun bad(other:MutableSet<String>, flag:Boolean) {
    val mixed = mutableMapOf("a" to mutableSetOf("known"), "b" to other)
    reactive(mixed)
    val maybe = if(flag) mutableSetOf("x") else other
    reactive(mutableMapOf("unsafe" to maybe))
    readonly(mutableMapOf("a" to 1.0)).clear()
    val typed = reactive(mutableSetOf("x"))
    typed.add(1)
    val nested = reactive(hashMapOf("a" to hashSetOf(2)))
    nested["a"]!!.add("bad")
}`)
  await assert.rejects(compileProject(root),e=>{
    const errors=e.message.split("\n").filter(line=>line.includes("VueCollections.kt:")&&line.includes("error:"))
    assert.equal(errors.length,5,e.message)
    assert.equal(errors.filter(line=>/MutableSet/.test(line)).length,2,e.message)
    assert.match(e.message,/unresolved reference 'clear'/i)
    assert.equal(errors.filter(line=>/argument type mismatch/i.test(line)).length,2,e.message)
    return true
  })
})

test("a KLIB-only npm package retains inferred Map/Set storage without the producer sources",async t=>{
  const producer=project(t,"tables")
  producer.put("src/Tables.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package upstream
@JsExport fun table()=mutableMapOf("a" to 1.0)
@JsExport fun tags()=mutableSetOf("first")
@JsExport fun groups()=mutableMapOf("a" to mutableSetOf("first"))
@JsExport fun fixed()=mapOf("a" to 2.0)
`)
  const built=await producer.build()
  const {root,put,build}=project(t,"reader")
  put("package.json",{name:"reader",type:"module",dependencies:{tables:"1.0.0"}})
  put("node_modules/tables/package.json",{name:"tables",version:"1.0.0",kjs:{
    format:1,kotlin:"2.5.0",requires:["kotlin"],libraries:["./tables.klib"]}})
  copyFileSync(built.klib,join(root,"node_modules/tables/tables.klib"))
  rmSync(producer.root,{recursive:true,force:true})
  put("src/ops.ts",`export function update(m:Map<string,number>,s:Set<string>){m.set("b",2);s.add("second")}
    export function nested(value:ReadonlyMap<string,Set<string>>){value.get("a")!.add("extra")}`)
  const source=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import upstream.*
import local.ops.update
import local.ops.nested
@JsExport fun run() {
    val nestedMap=groups()
    nested(nestedMap)
    check("extra" in nestedMap.getValue("a"))
    val m=table()
    val s=tags()
    update(m,s)
    check(m["b"]==2.0 && "second" in s)
}
`
  put("src/Use.kt",source)
  const result=await build()
  const mod=await import(pathToFileURL(result.js))
  mod.run()
  assert(!("table" in mod))
  put("src/Use.kt",source+"fun bad() = update(fixed(),tags())\n")
  await assert.rejects(build(),/TS2345.*ReadonlyMap/)
})

