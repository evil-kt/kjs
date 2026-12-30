import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { projectAt, importSources } from "../tool/project.mjs"
import { kotlinImports, completeImport, importCatalog, npmValues } from "../tool/imports.mjs"
import { projectApi } from "../tool/api.mjs"
import { fingerprint } from "../tool/compile.mjs"
import { createInference } from "../tool/infer.mjs"

test("only Kotlin import directives create requests, retaining original names, source lines and aliases",()=>{
  const text = `@file:Suppress("import npm.fake.other")
/* outer /* import local.missing.nope */ nested */
package demo
import npm.\`@demo\`.\`my-lib\`.data.pick as chosen; import local.catalog.select
// import node.fs.existsSync
import local.nested /* comment */ . book . *
import ordinary.module.Name
import node.path.basename
fun main() {
  println("""
import npm.other.fake
""")
}`
  const items=kotlinImports(text.replaceAll("\n","\r\n"),"src/Main.kt")
  assert.deepEqual(items.map(e=>[e.parts.join("."),e.name,e.line]),[
    ["npm.@demo.my-lib.data","pick",4],["local.catalog","select",4],["local.nested.book","*",6],["node.path","basename",8]
  ])
  for (const e of items) assert.ok(text.split("\n")[e.line-1].slice(e.column-1).startsWith(e.name))
})

test("shelf import candidates include Vue names that are absent from bindings and the JVM call plan",()=>{
  const root=resolve(import.meta.dirname,"../examples/kvue-vite")
  const p=projectAt(root)
  assert.equal(p.config.typescript,undefined)
  const {scripts}=importSources(p)
  const api=projectApi(p,undefined,{idea:true})
  const context={...api.context,catalog:importCatalog(p,scripts,api.completions)}
  const imports=context.imports
  assert.deepEqual(Object.keys(imports),["local.catalog","local.readingStatus","npm.vue"])
  assert.deepEqual(completeImport(context,"local.catalog"),["findBook","reading","select"])
  assert.ok(completeImport(context,"npm.vue").includes("ref"))
  assert.ok(completeImport(context,"npm").includes("vue"))
  assert.ok(completeImport(context,"npm.vue").includes("Ref"))
  assert.deepEqual(completeImport(context,"local.missing"),[])
  const vue=api.npm.get(imports["npm.vue"])
  assert.match(vue,/fun capitalize\(/)
  assert.doesNotMatch(vue,/fun ref\(/)
  const checker = createInference(api.header,api.base,context)
  try {
    const names = checker.plan().slice(3).map(v=>v[1])
    assert.ok(names.includes(imports["local.catalog"]+".select"))
    assert.ok(names.includes(imports["local.readingStatus"]+".statusLabel"))
    assert.deepEqual(names.filter(n=>n.startsWith(imports["npm.vue"]+".")),[imports["npm.vue"]+".capitalize"])
  } finally { checker.dispose() }
})

function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"imports-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(name,data)=>{
    const path=join(root,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof data==="string"?data:JSON.stringify(data))
  }
  put("package.json",{name:"example",type:"module"})
  put("kotlin.json",{platform:"browser"})
  put("src/catalog.ts","export interface Item { key:string }; export const total=4; export function item(): Item { return { key:'a' }}")
  return {root,put}
}

test("TS barrel dependencies watch bodies, hash inferred declarations and keep failed lookups live",t=>{
  const {root,put}=fixture(t)
  put("src/Main.kt","import local.public.find\nfun call() = find(1)")
  put("src/public.ts",'export { item as find } from "./catalog.js"')
  const item="export function item(i: number) { return i+1 }"
  put("src/catalog.ts",item)
  const inspect=()=>{
    const p=projectAt(root,{dev:true})
    const {kotlin}=importSources(p)
    const api=projectApi(p)
    const key=()=>fingerprint(p,kotlin,api).shared
    return {api,key,initial:key()}
  }
  const path=join(root,"src/catalog.ts")
  const first=inspect()
  assert.ok(first.api.inputs.includes(path))
  assert.match(first.api.dependencyTypes.get(path).types,/item\(i: number\): number/)
  put("src/catalog.ts",item.replace("+1","+2"))
  assert.notEqual(first.key(),first.initial) // changed between analysis and publish
  assert.equal(inspect().initial,first.initial)
  put("src/catalog.ts",item.replace("i+1","i.toString()"))
  assert.notEqual(inspect().initial,first.initial)
  put("src/catalog.ts","export function item(i: number): number\nexport function item(i: string): string\nexport function item(i: any) { return i }")
  assert.notEqual(inspect().initial,first.initial)
  put("src/catalog.ts",item.replace("item","other"))
  assert.throws(inspect,/no exported member|has no exported member/)
  put("src/catalog.ts",item+"\ndeclare global { interface Window { item: number } }")
  assert.ok(!inspect().api.dependencyTypes.has(path))
  put("src/catalog.ts",item)
  assert.equal(inspect().initial,first.initial)
})

test("star imports expose types without runtime values and retain the legacy API",t=>{
  const {root,put}=fixture(t)
  put("src/public.ts",'export { item as find, total } from "./catalog.js"; export type { Item } from "./catalog.js"')
  put("src/other.ts","export function legacy() { return 0 }")
  put("kotlin.json",{platform:"browser",typescript:{api:"src/other.ts"}})
  put("src/Main.kt","import local.public.*\nimport local.public.find as findItem\nimport dev.kjs.tables.legacy")
  const api=projectApi(projectAt(root))
  assert.match(api.kotlin,/fun legacy\(/)
  const [value]=api.npm.values()
  assert.match(value,/package local.public/)
  assert.match(value,/fun find\(/)
  assert.match(value,/val `total`: Double/)
  assert.match(value,/typealias Item = @dev\.kjs\.JsView/)
  assert.doesNotMatch(value,/external val Item|findItem/)
  assert.equal(api.symbols.find(s=>s.export==="Item").value,null)
  assert.equal(api.npm.size,1)
})

test("diagnostics refer to Kotlin imports, keep the environment boundary and reject ambiguous local paths",t=>{
  const {root,put}=fixture(t)
  const fails = (name,message)=>{
    put("src/Main.kt","package demo\nimport "+name+"\nfun main() {}")
    assert.throws(()=>projectApi(projectAt(root)),e=>{
      assert.match(e.message,message)
      assert.equal(e.location.file,join(root,"src/Main.kt"))
      assert.equal(e.location.line,2)
      return true
    })
  }
  fails("npm.notinstalled.label",/package.json/)
  fails("local.missing.label",/Cannot find local/)
  fails("local.catalog.unknown",/No named value export/)
  fails("local.catalog.default",/No named value export/)
  fails("node.notreal.fn",/Unknown Node module/)
  put("src/catalog.js","export const item=12")
  fails("local.catalog.item",/Ambiguous local module/)
  put("package.json",{name:"example",type:"module",dependencies:{dep:"1"}})
  put("node_modules/dep/package.json",{name:"dep",version:"1.0.0"})
  put("kotlin.json",{platform:"browser",dependencies:[]})
  fails("npm.dep.label",/excluded by dependencies/)
})

test("imports are grouped per environment and editor requests never alter files on disk",t=>{
  const {root,put}=fixture(t)
  put("kotlin.json",["src","other"].map(name=>({name,platform:"browser",include:[name+"/**/*.kt"]})))
  put("src/Main.kt","import local.catalog.item")
  put("other/Main.kt","import local.catalog.total")
  put("other/catalog.ts","export const total='hello'")
  const one=projectAt(root,{env:"src"}), two=projectAt(root,{env:"other"})
  const before=projectApi(one)
  const other=projectApi(two)
  assert.match([...other.npm.values()][0],/`total`: String/)
  assert.doesNotMatch([...before.npm.values()][0],/total/)
  const path=join(root,"src/Main.kt")
  const original=readFileSync(path,"utf8")
  importSources(one,{idea:true,additions:new Map([[path,"import local.catalog.total"]])})
  assert.match([...projectApi(one).npm.values()][0],/`total`: Double/)
  assert.equal(readFileSync(path,"utf8"),original)
  assert.doesNotMatch([...projectApi(projectAt(root,{env:"src"})).npm.values()][0],/total/)
})

test("call and construct ambiguity is reported on the original import",t=>{
  const {root,put}=fixture(t)
  put("src/model.ts",`
    export interface Both {
      (s: string): string
      new (n: number): object
      newInstance(): void
    }
    export declare const hybrid: Both
  `)
  put("src/Main.kt","package sample\nimport local.model.hybrid as action")
  assert.throws(()=>projectApi(projectAt(root)),e=>{
    assert.match(e.message,/Ambiguous invocation of local.model.hybrid/)
    assert.equal(e.location.line,2)
    assert.equal(e.location.column,20)
    return true
  })
})

test("expression completion enumerates permitted named values and scoped subpaths without executing packages",t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-npm-index-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(path,value)=>{
    const file=join(root,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof value==="string"?value:JSON.stringify(value))
  }
  put("package.json",{name:"app",dependencies:{vue:"*","@books/ui":"*",hidden:"*"}})
  put("kotlin.json",{platform:"browser",dependencies:["vue","@books/ui"]})
  for (const name of ["vue","@books/ui","hidden"]) {
    const dir="node_modules/"+name+"/"
    put(dir+"package.json",{name,version:"1.0.0",exports:{".":{types:"./index.d.ts",import:"./index.js"},
      "./widgets":{types:"./more.d.ts"},"./parts/*":"./parts/*.d.ts","./parts/private":null}})
    put(dir+"index.d.ts","export function ref(value:number):number; export type OnlyType=string")
    put(dir+"index.js","throw Error('must not load')")
    put(dir+"more.d.ts","export {ref} from './index.js'")
    put(dir+"parts/visible.d.ts","export const title:string")
    put(dir+"parts/private.d.ts","export const secret:string")
  }
  put("src/Main.kt","fun main() {}")
  const p=projectAt(root)
  const api=projectApi(p,undefined,{idea:true})
  const context={...api.context,catalog:importCatalog(p,[],api.completions)}
  const values=npmValues(context)
  assert.deepEqual(completeImport(context,"npm.@books.ui.parts"),["visible"])
  assert.deepEqual(values.find(v=>v.id==="@books/ui/widgets"),{id:"@books/ui/widgets",path:"npm.`@books`.ui.widgets",names:["ref"]})
  assert.deepEqual(values.filter(v=>v.names.includes("ref")).map(v=>v.id).sort(),["@books/ui","@books/ui/widgets","vue","vue/widgets"])
  assert.ok(!values.some(v=>v.id.startsWith("hidden") || v.names.includes("OnlyType") || v.names.includes("secret")))
})

test("IDE hints retain original overloads, Vue callback names and constrained keys",()=>{
  const p=projectAt(resolve(import.meta.dirname,"../examples/kvue-vite"))
  importSources(p,{idea:true,additions:new Map([[join(p.root,"src/BookCover.kt"),"import npm.vue.ref\nimport npm.vue.watch"]])})
  const {hints}=projectApi(p,undefined,{idea:true})
  const [select]=hints["local.catalog.select"]
  assert.ok(select.parameters[0].keys.includes("author"))
  assert.deepEqual(select.parameters[1].callback,[{name:"book",type:"Pick<Book, K>"}])
  const [ref]=hints["npm.vue.ref"]
  assert.match(ref.documentation,/inner value/)
  assert.match(ref.signature,/ref<T>/)
  assert.match(ref.kotlin,/external fun ref/)
  const watch=hints["npm.vue.watch"]
  assert.ok(watch.length>=2)
  assert.ok(watch.every(h=>h.parameters[2].optional))
  assert.equal(watch[0].parameters[1].callback[1].name,"oldValue")
})
