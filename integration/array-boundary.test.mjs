import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { compileProject } from "../tool/compile.mjs"

test("fixed Kotlin arrays are readable, only proven JS storage is resizable",async t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-array-boundary-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(name,value)=>writeFileSync(join(root,name),typeof value==="string"?value:JSON.stringify(value))
  mkdirSync(join(root,"src"))
  put("package.json",{name:"arrays",type:"module"})
  const config=fallback=>put("kotlin.json",{name:"bounds",platform:["kotlin","es"],typescript:{fallback},
    output:{type:"library",dir:"dist"}})
  config("error")
  put("src/api.ts",`
    export interface Row { readonly id: number; name: string }
    export type Strings = string[]
    export function title(rows: readonly Row[]) { return rows[0].name }
    export function rename(rows: readonly Row[]) { rows[0].name="written" }
    export function insert(rows: Row[]) { rows.push({id:9,name:"JS"}) }
    export function append(xs:string[]) { return xs.push("changed") }
    export function truncate(xs:string[]) { xs.length=0 }
    export function first<T>(xs: readonly T[]):T { return xs[0] }
    export function identity<T>(v:T):T { return v }
    export function same(a:any,b:any) { return a===b }
    export function generic<T>(xs:T[]) { xs.pop() }
    export function constrained<T extends string[]>(xs:T) { xs.splice(0,1) }
    export function boxed(v:{ readonly items:string[] }) { v.items.pop() }
    export function numbers(xs: number[]) { xs[0]=1.5 }
    export function input(): string[] { return ["js"] }
    export function readOnly(): readonly string[] { return ["js"] }
    export function box(): { items:string[] } { return { items:["hi"] } }
    export function kind(xs:string[]):number
    export function kind(xs:readonly string[]):string
    export function kind(xs:readonly string[]):string|number { return xs[0] }
  `)
  const header=`@file:OptIn(kotlin.js.ExperimentalJsExport::class,kotlin.js.ExperimentalJsCollectionsApi::class)
import local.api.*
import kotlin.js.collections.JsArray
import kotlin.js.collections.JsReadonlyArray
data class Book(val id:Int, var name:String)
data class Bag(val items:Array<String>)
fun <T> retain(value:T) = value
fun acceptResizable(xs: Strings) = append(xs)
`
  const source=header+`
fun readonly(a:Array<out Book>,b:JsReadonlyArray<Book>,c:ArrayList<out Book>) = title(a)+title(b)+title(c)
fun fromJs(xs: JsArray<String>) = append(xs)
@JsExport fun run() {
    val fixed = arrayOf("kotlin")
    val restore = identity(fixed)
    val selected: String = kind(fixed)
    check(selected=="kotlin" && same(fixed, restore))
    check(append(arrayOf("temporary"))==2.0)
    restore[0] = "new"
    val value: String = first(fixed)
    check(value=="new")
    val row = Book(1,"start")
    val saved: Array<Book> = arrayOf(row)
    check(title(saved)=="start")
    rename(saved)
    check(row.name=="written" && same(row,first(saved)))
    val resizable = arrayListOf("a")
    check(append(resizable)==2.0 && resizable.size==2)
    val view = resizable.asJsArrayView()
    check(fromJs(view)==3.0 && resizable.size==3)
    val original = input()
    val retained = identity(original)
    check(append(retained)==2.0 && original.size==2)
    val named: Strings = original
    check(append(named)==3.0 && same(named,original))
    check(append(retain(original))==4.0)
    val cell=box()
    val old=cell.items
    check(append(old)==2.0)
    truncate(old)
    check(cell.items.isEmpty())
    val items: JsReadonlyArray<String> = resizable.asJsReadonlyArrayView()
    check(first(items)=="a")
}
`
  put("src/Main.kt",source)
  const result=await compileProject(root)
  const loaded=await import(pathToFileURL(result.js))
  loaded.run()
  const failures=[
    ["append(held)",/TS2345.*fixed length/],
    ["truncate(fixed)",/TS2345.*fixed length/],
    ["append(identity(held))",/TS2345.*fixed length/],
    ["append(retain(held))",/TS2345.*fixed length/],
    ["append(retyped)",/TS2345.*fixed length/],
    ["previous = fixed",/TS2322.*fixed length/],
    ["append(heldNullable!!)",/TS2345.*fixed length/],
    ["val alias: Strings = held",/TS2322.*fixed length.*resizable JS/],
    ["acceptResizable(held)",process.env.KJS_STOCK_COMPILER==="1" ? /TS2322.*fixed length.*resizable JS/ : /argument type mismatch/],
    ["fun badReturn(): Strings = held",/TS2322.*fixed length.*resizable JS/],
    ["generic(held)",/TS2345.*fixed length/],
    ["constrained(held)",/TS2344.*fixed length/],
    ["box().items = held",/TS2322.*fixed length/],
    ["boxed(Bag(held))",/TS2345/],
    ["append(ro)",/TS2345/],
    ["append(readOnly())",/TS2345/],
    ["append(readonlyList)",/TS2345/],
    ["append(projected)",/TS2345/],
    ["insert(saved)",/TS2345/],
    ["insert(native)",/TS2345/],
    ["numbers(ints)",/TS2345/],
    ["append(if (flag) input() else held)",/TS2345/],
    ["append(if (flag) held else input())",/TS2345/]
  ]
  const prefix=`
fun fail(fixed:Array<String>,ro:Array<out String>,readonlyList:ArrayList<out String>,
         projected:JsReadonlyArray<String>,native:ArrayList<Book>,ints:ArrayList<Int>,flag:Boolean){
    val held=arrayOf("saved")
    val saved=arrayOf(Book(2,"title"))
    val retyped:Array<String> = input()
    val heldNullable:Array<String>? = if (flag) held else null
    var previous = input()
`
  put("src/Main.kt",source+prefix+failures.map(([s])=>"    "+s).join("\n")+"\n}")
  await assert.rejects(compileProject(root),err=>{
    const lines=err.message.split("\n")
    assert.equal(lines.filter(l=>l.includes("Main.kt:") && l.includes("error:")).length,failures.length,err.message)
    for(const [i,[text,pattern]] of failures.entries()){
      const line=(source+prefix).split("\n").length+i
      assert.ok(lines.some(l=>l.includes("Main.kt:"+line+":") && pattern.test(l)),text+"\n"+err.message)
    }
    assert.doesNotMatch(err.message,/exception:|needs TypeScript/i)
    return true
  })
  // A forced checker route still sees a readonly array, never a mutable T[].
  config("typescript")
  put("src/Main.kt",header+'fun fail(held:Array<String>) = append(held)\n')
  const old=process.env.KJS_INFERENCE_MODE
  try {
    process.env.KJS_INFERENCE_MODE="checker"
    await assert.rejects(compileProject(root),/TS(?:2345|4104).*readonly/i)
  } finally {
    if (old==null) delete process.env.KJS_INFERENCE_MODE
    else process.env.KJS_INFERENCE_MODE=old
  }
  assert.match(readFileSync(result.js,"utf8"),/fixed|changed|kotlin/)
})
