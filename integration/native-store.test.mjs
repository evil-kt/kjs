import { linkedOutput } from "./linked-output.mjs"
import assert from "node:assert/strict"
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { compileProject } from "../tool/compile.mjs"
import { projectAt } from "../tool/project.mjs"
import { projectApi } from "../tool/api.mjs"
import { projectionLibraries } from "../tool/klib.mjs"
const repo=resolve(import.meta.dirname,"..")
const read=path=>readFileSync(path,"utf8")

test("TS symbols, two-way assignment, generics, alias identity and native JS operations",async t=>{
  const base=join(repo,".kjs")
  mkdirSync(base,{recursive:true})
  const root=mkdtempSync(join(base,"native-store-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const src=join(root,"src")
  cpSync(join(repo,"examples/native-store/src"),src,{recursive:true})
  const put=(name,text)=>writeFileSync(join(src,name),text)
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"demo",type:"module",dependencies:{vue:"3.5.44"}}))
  copyFileSync(join(repo,"examples/native-store/kotlin.json"),join(root,"kotlin.json"))
  for (const file of ["classes.ts","Classes.kt"]) copyFileSync(join(import.meta.dirname,"native",file),join(src,file))
  put("reexport.ts",`
    export { Parent as Source } from "./classes.js"
    export type { Parent as ParentType } from "./classes.js"
    export type { Book as Identifier } from "./store.js"
    export * as Namespace from "./classes.js"
  `)
  put("only.ts",'export interface Label { content: string }\nthrow Error("type-only import ran")')
  put("jsstore.js",`export default class JSStore {
      /** @param {string} value */
      constructor(value) {this.value = value}
      get() {return this.value}
    }`)
  const api=projectApi(projectAt(root))
  const original=api.symbols.find(s=>s.export==="Parent")
  const reexport=api.symbols.find(s=>s.export==="Source")
  assert.equal(original.id,reexport.id)
  assert.equal(original.declarationId,reexport.declarationId)
  assert.notEqual(original.runtime,reexport.runtime)
  assert.equal(original.source.file,join(src,"classes.ts"))
  assert.equal(reexport.source.file,original.source.file)
  assert.equal(api.symbols.find(s=>s.export==="Label").value,null)
  assert.equal(api.symbols.find(s=>s.export==="Namespace").namespace,true)
  for (const value of api.npm.values()) assert.doesNotMatch(value,/external (class|interface) |Shape_|REDECLARATION/)
  const result=await compileProject(root)
  const mod=await import(pathToFileURL(result.js))
  assert.equal(mod.cases(),">titlehello2extra1childnewparentcall:plainconstructeddual")
  assert.equal(mod.crossModule(),"okyes1yesHi AdaKotlin JS")
  assert.equal(mod.kinds(),"yesnullaxabxab")
  assert.equal(mod.receivers(),"yesokokcurrenttitle")
  assert.equal(mod.cells(),"typed/native")
  assert.deepEqual(JSON.parse(JSON.stringify(mod.demo())),[{id:4,title:"kjs"}])
  assert.match(linkedOutput(result.js),/constructJs\(ctor\(\),/)
  assert.match(read(join(dirname(result.js),"kotlin_dev_kjs_runtime/dev/kjs/JsSignature.mjs")),/new ctor\(\.\.\.values\)/)
  const [index]=projectionLibraries([result.klib])
  assert.ok(index.types.length<80)
  assert.ok(index.types.some(t=>t.tree[2][0]==="reference"),"unbounded applications must have a finite frontier")
  assert.doesNotMatch(JSON.stringify(index),/\.kjs\/|\/Users\/|\.d\.ts:/)
  assert.doesNotMatch(linkedOutput(result.types),/jsinfer|Shape_|row_|decl_/)

  const cases=[
    ['val bad: Page<Book> = authors',/expected 'Page<Book>', actual 'Page<Author>'/],
    ['val missing: Book = authors.current',/expected 'Book', actual 'Author'/],
    ['val invalid: Store<String>? = null',/TS2344/],
    ['val wrong: Double = store.get("title")',/actual 'String'/],
    ['store.get("email")',/TS2345.*email/],
    ['store.create(b)',/unresolved reference 'create'/i],
    ['Store.get("title")',/unresolved reference 'get'/i],
    ['Store<Book>(a)',/TS2345/],
    ['BookStore(arrayListOf(Missing(1)))',/TS2345/],
    ['BookStore(arrayListOf(Locked(1,"x")))',/TS2345/],
    ['insert(arrayListOf(shelf.Book(1,"x")))',/TS2345/],
    ['insert(arrayOf(shelf.Book(1,"x")))',/TS2322/],
    ['insert(readonly)',/TS2345/],
    ['BookStore(abstractList)',/structural TS declaration/],
    ['BookStore(mutable)',/structural TS declaration/],
    ['BookStore(arrayListOf(shelf.Book(1,"x"))).find("bad")',/TS2345.*bad/],
    ['b.id = 1.0',/cannot be reassigned/i],
    ['val unsafe: shelf.Book = b',/type mismatch/i],
    ['val wrong: Parent = shadow',/type mismatch/i],
    ['p.secret',/unresolved reference.*secret/i],
    ['p.brand',/unresolved reference.*brand/i],
    ['p.label(false)',/TS2769/],
    ['val no = any is Book',/cannot check/i],
    ['val typeOnly = any is ParentType',/cannot check/i],
    ['val erased = any is Store<Book>',/cannot check/i],
    ['val incompatible: String = reader.value.id',/type mismatch/i],
    ['reader.value = a',/type mismatch/i],
    // Stock K2 also lists the rejected extension on Book when explaining
    // why the narrower Pick<Book, "id" | "title"> cannot read author.
    ['summary.author',process.env.KJS_STOCK_COMPILER==="1"
      ? /candidate 'var Book\.author: String\?' is inapplicable.*'BookSummary'/i
      : /unresolved reference.*author/i],
    ['accessor.current = "wrong"',/type mismatch.*String.*Double/i],
    ['Service.title = "wrong"',/type mismatch.*String.*Double/i],
    ['Mapper(b).map { it.email }',/unresolved reference.*email/i]
  ]
  const prefix=`@file:OptIn(kotlin.js.ExperimentalJsCollectionsApi::class)
import local.store.*
import local.store.default as BookStore
import local.classes.Service
import local.classes.accessor
import local.classes.Mapper
import local.classes.Parent
import local.classes.Shadow
import local.reexport.ParentType
import npm.vue.Ref
data class Missing(val id:Int)
data class Locked(val id:Int,val title:String)
fun bad(b:Book,a:Author,authors:Page<Author>,store:Store<Book>,p:Parent,shadow:Shadow,any:Any,reader:Ref<Book>,summary:BookSummary,
        readonly:kotlin.js.collections.JsReadonlyArray<Book>,abstractList:List<Book>,mutable:MutableList<Book>) {
`
  put("Errors.kt",prefix+cases.map(([code])=>"  "+code).join("\n")+"\n}")
  await assert.rejects(compileProject(root),error=>{
    const lines=error.message.split("\n")
    for(const [i,[code,pattern]] of cases.entries()){
      const line=prefix.split("\n").length+i
      assert.ok(lines.some(l=>l.includes("Errors.kt:"+line+":") && pattern.test(l)),code+"\n"+error.message)
    }
    return true
  })
})

test("unresolved TS queries on constructors, static and instance methods use the actual checker receiver",async t=>{
  const base=join(repo,".kjs")
  mkdirSync(base,{recursive:true})
  const root=mkdtempSync(join(base,"named-fallback-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const src=join(root,"src")
  mkdirSync(src)
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"fallback",type:"module"}))
  writeFileSync(join(root,"kotlin.json"),JSON.stringify({name:"fallback",platform:["kotlin","es"]}))
  writeFileSync(join(src,"external.ts"),`
    export const tag: string = "example"
    export default class Values {
      readonly text: typeof tag = tag
      constructor(value: typeof tag) { this.text = value }
      static measure(value: typeof tag): number { return value.length }
      show(value: typeof tag): typeof tag { return value + this.text }
    }
  `)
  const use=join(src,"Main.kt")
  const kotlin=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import local.external.default as Values
fun render(v:Values):String = v.show("!") + v.text
@JsExport fun demo():String {
  val size:Double = Values.measure("value")
  val current = Values("text")
  val result:String = current.show("!")
  return size.toInt().toString() + result
}
`
  writeFileSync(use,kotlin)
  const output=await compileProject(root)
  const m=await import(pathToFileURL(output.js))
  assert.equal(m.demo(),"5!text")
  assert.match(linkedOutput(output.types),/export declare function render\(/)
  writeFileSync(use,kotlin+"\nfun wrong() = Values(1.0)")
  await assert.rejects(compileProject(root),/TS2345/)
})

test("configured JS classes use the same constructor and type projections as import-driven modules",async t=>{
  const root=mkdtempSync(join(repo,".kjs/legacy-classes-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const src=join(root,"src")
  const pkg=join(root,"node_modules/books")
  mkdirSync(src)
  mkdirSync(pkg,{recursive:true})
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"explicit",type:"module",dependencies:{books:"1.0.0"}}))
  writeFileSync(join(root,"kotlin.json"),JSON.stringify({name:"explicit",platform:["kotlin","es"],
    typescript:{api:"src/api.ts",npm:{models:{package:"books",exports:["Label","Title"]}},fallback:"error"},
    output:{type:"library",dir:"dist"}}))
  writeFileSync(join(src,"api.ts"),"export class Local { constructor(public message:string){} }")
  writeFileSync(join(pkg,"package.json"),JSON.stringify({name:"books",version:"1.0.0",type:"module",
    exports:{".":{types:"./index.d.mts",import:"./index.mjs"}}}))
  writeFileSync(join(pkg,"index.d.mts"),"export interface Title { name:string }\nexport class Label { constructor(name:string); name:string }")
  writeFileSync(join(pkg,"index.mjs"),"export class Label { constructor(name){this.name=name} }")
  const code=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import dev.kjs.tables.Local
import dev.kjs.npm.models.Label
import dev.kjs.npm.models.Title
@JsExport fun named():String {
    val typed: Title = Label("shelf")
    val first: Local = Local("book")
    return first.message + typed.name
}`
  const kt=join(src,"Usage.kt")
  writeFileSync(kt,code)
  const data=projectApi(projectAt(root))
  assert.doesNotMatch([data.kotlin,...data.npm.values()].join("\n"),/external (class|interface)/)
  const {js}=await compileProject(root)
  assert.equal((await import(pathToFileURL(js))).named(),"bookshelf")
  writeFileSync(kt,code.replace('Label("shelf")','Label(1)'))
  await assert.rejects(compileProject(root),/TS2345/)
})
