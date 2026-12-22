import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { unzipSync } from "fflate"
import ts from "typescript"

const get = (row,key) => row.properties.find(p => p.name===key)
const find = (row,key) => row.functions.find(f => f.name===key)
const label = annotations => annotations.find(x=>x.annotation==="demo.Label")?.arguments[0].value
const message = expr => error => expr.test(String(error))

function inspectSchema(metadata, mode) {
  const schema=JSON.parse(metadata.schema)
  assert.equal(schema.version,1)
  assert.equal(schema.mode,mode)
  assert.equal(schema.module,"<catalog>")
  const names=schema.classes.map(c=>c.name)
  assert.deepEqual(names,[...new Set(names)].sort())
  assert.ok(names.includes("demo.Book") && names.includes("demo.Book.Nested"))
  assert.equal(names.includes("demo.Unused"),mode==="all")
  assert.ok(!names.includes("demo.PrivateClass"))
  assert.ok(!names.some(n=>n.startsWith("dev.kjs.reflection.")))
  const book=metadata.describe("demo.Book")
  assert.equal(book.data,true)
  assert.equal(book.kind,"CLASS")
  assert.equal(book.modality,"FINAL")
  assert.equal(book.visibility,"public")
  assert.ok(book.superTypes.some(t=>t.name==="demo.Named"))
  assert.equal(label(book.annotations),'图书\n"Book"📚')
  const info=book.annotations.find(x=>x.annotation==="demo.Info")
  assert.deepEqual(info.arguments[0].value,["print","digital"])
  assert.equal(info.arguments[1].value.type.name,"kotlin.String")
  assert.equal(info.arguments[2].value.constant,"demo.Tone.WARM")
  const primary=book.constructors.find(x=>x.primary)
  assert.deepEqual(primary.parameters.map(p=>[p.name,p.type.name,p.type.nullable,p.optional]),[
    ["title","kotlin.String",false,false],["copies","kotlin.Int",false,true],["note","kotlin.String",true,true]
  ])
  assert.equal(label(primary.parameters[1].annotations),"stock")
  assert.equal(label(get(book,"title").annotations),"display")
  assert.equal(label(get(book,"total").getterAnnotations),"derived")
  assert.equal(label(get(book,"status").fieldAnnotations),"storage")
  assert.equal(get(book,"status").setterVisibility,"private")
  assert.equal(get(book,"secret").visibility,"private")
  assert.equal(get(book,"secret").read,null)
  assert.equal(get(book,"status").write,null)
  assert.equal(get(book,"title").mutable,false)
  const typed=find(book,"typed")
  const map=typed.parameters[0].type
  assert.equal(map.name,"kotlin.collections.Map")
  assert.equal(map.nullable,true)
  const list=map.arguments[1].type
  assert.equal(list.name,"kotlin.collections.MutableList")
  assert.equal(list.nullable,true)
  assert.equal(list.arguments[0].variance,"out")
  assert.equal(list.arguments[0].type.nullable,true)
  assert.equal(list.arguments[0].type.name,"kotlin.Number")
  assert.equal(typed.returns.arguments[0].variance,"star")
  assert.equal(find(book,"deferred").suspend,true)
  assert.equal(find(book,"join").parameters[0].varargElement.name,"kotlin.String")
  assert.equal(find(book,"wrap").typeParameters[0].name,"R")
  assert.equal(find(book,"wrap").returns.arguments[0].type.scope,"function")
  assert.equal(find(book,"label").annotations.find(x=>x.annotation==="kotlin.js.JsName").arguments[0].value,"describeForJs")
  const box=metadata.describe("demo.Box")
  assert.equal(get(box,"item").type.scope,"class")
  assert.equal(get(box,"next").type.nullable,true)
  const shelf=metadata.describe("demo.Shelf")
  assert.equal(shelf.parameters[0].variance,"out")
  assert.equal(shelf.parameters[0].bounds[0].name,"kotlin.CharSequence")
  assert.equal(metadata.describe("demo.Catalog").kind,"OBJECT")
  assert.equal(metadata.describe("demo.Named").kind,"INTERFACE")
  assert.equal(metadata.dispatch,undefined)
  if (mode==="describe") {
    assert.equal(schema.actionCount,0)
    assert.throws(()=>metadata.construct("demo.Book",["Metro"]),message(/schemaOnly/))
    assert.throws(()=>metadata.isInstance("demo.Book",{}),message(/No live access/))
    return schema
  }
  const slots=[]
  for (const c of schema.classes) {
    slots.push(c.classRef,c.check,c.singleton)
    for (const f of [...c.constructors,...c.functions]) slots.push(...Object.values(f.slots??{}))
    for (const p of c.properties) slots.push(p.read,p.write)
  }
  assert.deepEqual(slots.filter(v=>v!==null).sort((a,b)=>a-b),Array.from({length:schema.actionCount},(_,i)=>i))
  return schema
}

function inspectActions(m, mode) {
  const book=m.construct("demo.Book",["Metro"])
  assert.equal(m.nameOf(book),"demo.Book")
  assert.equal(m.isInstance("demo.Book",book),true)
  assert.equal(m.isInstance("demo.Named",book),true)
  assert.equal(m.isInstance("demo.Book",null),false)
  assert.equal(m.isInstance("demo.Counter",book),false)
  assert.equal(m.get(book,"title"),"Metro")
  assert.equal(m.get(book,"copies"),2)
  assert.equal(m.get(book,"note"),null)
  assert.equal(m.get(book,"status"),"new")
  m.set(book,"copies",4)
  assert.equal(m.get(book,"total"),8)
  m.set(book,"discount",120)
  assert.equal(m.get(book,"discount"),100)
  m.call(book,"update",[])
  assert.equal(m.get(book,"status"),"updated")
  assert.equal(m.call(book,"decorated",[]),"<Metro>")
  assert.equal(m.call(book,"label",[]),"book:Metro:4!")
  assert.equal(m.callBy(book,"label",{suffix:"?"}),"book:Metro:4?")
  assert.equal(m.callBy(book,"caption",{page:7}),"Metro/7")
  assert.equal(m.call(book,"format(kotlin.String)",["4"]),"str:4")
  assert.equal(m.call(book,"format(kotlin.Int)",[4]),"int:4")
  assert.equal(m.call(book,"component1",[]),"Metro")
  const copy=m.callBy(book,"copy",{copies:11})
  assert.notEqual(book,copy)
  assert.equal(m.get(copy,"title"),"Metro")
  assert.equal(m.get(copy,"copies"),11)
  assert.equal(m.get(book,"copies"),4)
  assert.equal(m.get(m.construct("demo.Book",[3],"<init>(kotlin.Int)"),"title"),"volume-3")
  const named=m.constructBy("demo.Book",{note:"gift",title:"Paris"})
  assert.equal(m.get(named,"note"),"gift")
  assert.equal(m.get(named,"copies"),2)
  assert.equal(m.get(m.constructBy("demo.Book",{note:null,title:"Empty"}),"note"),null)
  const nested=m.construct("demo.Book.Nested",["nested"])
  assert.equal(m.nameOf(nested),"demo.Book.Nested")
  assert.equal(m.get(nested,"value"),"nested")
  const box=m.construct("demo.Box",[book])
  assert.equal(m.call(box,"take",[]),book)
  m.set(box,"item",copy)
  assert.equal(m.get(box,"item"),copy)
  assert.equal(m.get(box,"next"),null)
  const catalog=m.singleton("demo.Catalog")
  assert.strictEqual(catalog,m.singleton("demo.Catalog"))
  assert.equal(m.call(catalog,"version",[]),"1.0")
  const options=m.construct("demo.Options",[9])
  assert.equal(m.get(options,"a"),9)
  assert.equal(m.get(options,"e"),5)

  // Each rejection exercises a different boundary; public properties
  // cannot be made writable by editing a returned descriptor copy.
  const edited=m.describe("demo.Book")
  get(edited,"title").write=get(edited,"copies").write
  assert.throws(()=>m.set(book,"title","x"),message(/Unwritable/))
  assert.throws(()=>m.set(book,"status","x"),message(/Unwritable/))
  assert.throws(()=>m.get(book,"secret"),message(/Unreadable/))
  assert.throws(()=>m.call(book,"hidden",[]),message(/nonPublic/))
  assert.throws(()=>m.call(book,"internalMethod",[]),message(/nonPublic/))
  assert.throws(()=>m.construct("demo.SealedDoor",["hidden"]),message(/nonPublic/))
  assert.throws(()=>m.call(book,"deferred",[]),message(/suspend/))
  assert.throws(()=>m.call(book,"wrap",[42]),message(/genericCallable/))
  assert.throws(()=>m.call(book,"join",[["abc"]]),message(/vararg/))
  assert.throws(()=>m.construct("demo.Shelf",["x"]),message(/boundedGenericClass/))
  assert.throws(()=>m.constructBy("demo.Options",{e:6}),message(/Unsupported default/))
  assert.throws(()=>m.construct("demo.Book",[]),message(/Missing argument title/))
  assert.throws(()=>m.constructBy("demo.Book",{title:"extra",bad:true}),message(/Unknown argument bad/))
  assert.throws(()=>m.construct("demo.Book",["x",1,null,2]),message(/Too many/))
  assert.throws(()=>m.construct("demo.Book",["x",undefined]),message(/Omit copies/))
  assert.throws(()=>m.set(book,"copies",null),message(/Null is not allowed/))
  for(const value of ["4",1.5,NaN,Infinity,2147483648,-2147483649]) {
    assert.throws(()=>m.set(book,"copies",value),message(/Invalid copies/))
  }
  assert.throws(()=>m.call(book,"format",[1]),message(/Ambiguous/))
  assert.throws(()=>m.call(book,"format(kotlin.Int)",["wrong"]),message(/Invalid x/))
  assert.throws(()=>m.call(book,"describeForJs",[]),message(/No function/))
  assert.throws(()=>m.get({},"title"),message(/Unregistered receiver/))
  assert.throws(()=>m.get(book,"unknown"),message(/No property/))
  assert.throws(()=>m.describe("demo.PrivateClass"),message(/No registered class/))
  if(mode==="all") {
    const unused=m.construct("demo.Unused",[])
    assert.equal(m.call(unused,"sentinel",[]),"DoNotKeepThisMethodBody")
  } else assert.throws(()=>m.describe("demo.Unused"),message(/No registered class/))
  return Object.keys(book)
}

function checkTs(out,mode) {
  const file=join(out,"consumer.mts")
  writeFileSync(file,mode==="schema" ? `
import { kModuleMetadata } from "./catalog.mjs"
const json: string = kModuleMetadata.get()
` : `
import { kModuleMetadata } from "./catalog.mjs"
const index = kModuleMetadata.get()
const book = index.construct("demo.Book", ["Metro"])
index.set(book, "copies", 4)
const title = index.get(book, "title")
const className: string | null | undefined = index.nameOf(book)
const exists: boolean = index.isInstance("demo.Book", book)
const json: string = index.schema
// @ts-expect-error Only the module entry point is exported.
import { Book } from "./catalog.mjs"
// @ts-expect-error The API requires a Kotlin name, not a JS constructor.
index.construct(42, [])
`)
  const program=ts.createProgram([file],{noEmit:true,strict:true,types:[],
    module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler,target:ts.ScriptTarget.ES2022})
  const diagnostics=ts.getPreEmitDiagnostics(program)
  assert.deepEqual(diagnostics.map(d=>ts.flattenDiagnosticMessageText(d.messageText," ")),[])
}

export async function verify(out,mode) {
  const path=join(out,"catalog.mjs")
  const mod=await import(path)
  const js=readFileSync(path,"utf8")
  const klib=readFileSync(join(out,"catalog.klib"))
  const result={mode,classes:0,actions:0,klib:klib.length,esm:Buffer.byteLength(js),
    gzip:gzipSync(js,{level:9}).length,schema:0,examples:Object.keys(mod)}
  assert.equal(mod.version(),"reflection-test")
  assert.equal(mod.Book,undefined)
  assert.equal(mod.Counter,undefined)
  assert.equal(mod.Unused,undefined)
  assert.doesNotMatch(js,/DoNotKeepSecretBody|DoNotKeepPrivateClass|NotCallableInternal|IrLinkageError/)
  assert.equal(js.includes("DoNotKeepThisMethodBody"),mode==="all")
  if(mode==="off") {
    assert.equal(mod.kModuleMetadata,undefined)
    return result
  }
  const metadata=mod.kModuleMetadata.get()
  assert.strictEqual(metadata,mod.kModuleMetadata.get())
  const raw = mode==="schema" ? metadata : metadata.schema
  const doc = mode==="schema" ? JSON.parse(raw) : inspectSchema(metadata,mode)
  assert.equal(doc.mode,mode)
  if(mode==="schema") {
    assert.equal(doc.actionCount,0)
    assert.ok(doc.classes.some(c=>c.name==="demo.Book"))
    assert.equal(mod.ModuleMetadata,undefined)
    assert.doesNotMatch(js,/class Book[ {]/)
  }
  const archive=unzipSync(klib)
  assert.ok(Buffer.from(archive["default/ir/strings.knt"]).includes(raw))
  writeFileSync(join(out,"schema.json"),JSON.stringify(doc,null,2)+"\n")
  result.classes=doc.classes.length
  result.actions=doc.actionCount
  result.schema=Buffer.byteLength(raw)
  result.typeCheck=ts.version
  checkTs(out,mode)
  if (mode==="marked" || mode==="all") result.actualOwnKeys=inspectActions(metadata,mode)
  return result
}
