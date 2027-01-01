import assert from "node:assert/strict"
import test from "node:test"
import ts from "typescript"
import { EventEmitter, once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { publicSignature } from "../tool/export-values.mjs"
import { sourceProvider } from "../tool/idea-references.mjs"
import { referenceChannel } from "../tool/idea-queries.mjs"
import { liveEntries } from "../tool/idea.mjs"
import { projectAt } from "../tool/project.mjs"

function fixture(t, direct=true) {
  const repo = resolve(import.meta.dirname,"..")
  mkdirSync(join(repo,".kjs"),{recursive:true})
  const root=mkdtempSync(join(repo,".kjs/links-"))
  const put=(name,src)=>{
    const path=join(root,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,src)
    return path
  }
  put("package.json",'{"name":"test","type":"module","dependencies":{"vue":"3.5.44"}}')
  put("kotlin.json",JSON.stringify({name:"books",platform:"browser",compilerOptions:{freeCompilerArgs:direct?[]:["-Xir-per-module"]}}))
  const entries=direct ? {"src/Book.kt":"Book.export.mjs"} : {}
  const names = 'export declare class Book { get title(): string; get pages(): number }\nexport declare function current():Book'
  const types=put(".kjs-idea/books.d.mts",direct ? 'export * from "./Book.export.mjs"' : names)
  if (direct) {
    put(".kjs-idea/Book.export.d.mts",names)
    put(".kjs-idea/kt/src/Book.d.kt.ts",'export * from "../../Book.export.mjs"')
  }
  const scripts=[]
  const make=(file,content)=>{
    const path=put("src/"+file,content)
    scripts.push(path)
    return path
  }
  const services=[]
  function service(options, api) {
    const project=projectAt(root)
    if (api) project.api=api
    const provider=sourceProvider(project,scripts,types,entries,options)
    services.push(provider)
    return provider
  }
  t.after(()=>{for (const item of services) item.dispose();rmSync(root,{recursive:true,force:true})})
  return {root,make,service,entries,put}
}

test("public value aliases navigate to their Kotlin origin without acquiring rename ownership",t=>{
  const {put,make,service}=fixture(t)
  const name=publicSignature("views","createBook","Book","<T>(row:T)=>T")
  put(".kjs-idea/Book.export.d.mts","export declare class Book {}\n"+name)
  make("consumer.ts",'import {createBook as use} from "./Book.kt"; use("hello")')
  const provider=service()
  const links=provider.index().links.filter(x=>x.name==="Book")
  assert.ok(links.length>0)
  assert.ok(links.every(x=>x.edit==="navigate"))
  assert.equal(provider.layout[0].ranges.at(-1).plugin,"views")
  for(const type of ["string; export const bad:number","number=5","any, other: string"])
    assert.throws(()=>publicSignature("views","createBook","Book",type),/one TypeScript type/)
})

test("reference host accepts both case-sensitive and case-insensitive TS systems", t => {
  const native=ts.sys.useCaseSensitiveFileNames
  t.after(()=>{ ts.sys.useCaseSensitiveFileNames=native })
  for (const sensitive of [true,false]) {
    ts.sys.useCaseSensitiveFileNames=sensitive
    const {make,service}=fixture(t)
    make("caller.ts",'import {current} from "./Book.kt"; current().title')
    const result=service().index()
    assert.equal(result.links.filter(link=>link.name==="title").length,1)
  }
})

test("reference sessions coalesce edits, cancel stale queries and isolate failed modules",async () => {
  const messages = new EventEmitter()
  const started = Promise.withResolvers(), ready = Promise.withResolvers()
  const seen = [], sent = [], closed = []
  const channel = referenceChannel(messages,result => {sent.push(result); ready.resolve(result)}, [
    {
      module:"web",
      async index(documents,renames,signal) {
        const text = documents.get("draft.ts")
        seen.push(text)
        if (text==="a") {
          started.resolve()
          await once(signal,"abort")
        }
        return {module:"web",text}
      },
      dispose(){closed.push("web")}
    },
    {
      module:"app",
      index(){throw Error("missing declarations")},
      dispose(){closed.push("app")}
    }
  ])
  const request=(revision,text) => messages.emit("line",JSON.stringify({
    revision,overlays:{"draft.ts":text},renames:[]
  }))
  try {
    request(1,"a")
    await started.promise
    request(2,"b")
    request(3,"c")
    request(2,"stale")
    const result = await ready.promise
    assert.deepEqual(seen,["a","c"])
    assert.equal(result.revision,3)
    assert.deepEqual(result.results[0],{module:"web",text:"c"})
    assert.deepEqual(result.results[1],{module:"app",problems:["missing declarations"],
      documents:[],links:[],navigation:[]})
  } finally { await channel.close() }
  assert.deepEqual(closed,["web","app"])
  assert.equal(messages.listenerCount("line"),0)
  assert.equal(sent.length,1)
})

test("export ownership survives aliases and derived keys without matching unrelated fields or strings",t=>{
  const {make,service}=fixture(t)
  make("public.ts",'export {Book as Volume, current as selected} from "./Book.kt"')
  const source = `import {Volume,selected} from "./public"
const book = selected()
const { title } = book
const { title: alias } = book
const view: Pick<Volume, "title"> = book
const key: Volume["title"] = view.title
console.log("title",title,alias,book["title"],book?.title)
const dto = { title: book.title }
const other: {title:string} = book
console.log(dto.title,other.title)
function uncertain(value: Volume | {title:string}) { return value.title }
function untyped(value:any) { return value.title }`
  make("consumer.ts",source)
  const index=service().index()
  const hits=index.links.filter(x=>x.name==="title")
  assert.deepEqual(hits.map(h=>h.edit),["destructure",...Array(7).fill("direct"),"uncertain"])
  assert.ok(hits.every(h=>h.owner==="Book" && source.slice(h.start,h.end)==="title"))
  assert.ok(hits.find(h=>h.start===source.indexOf("view.title")+5).projection)
  assert.equal(hits.filter(h=>h.role==="TYPE").length,2)
  assert.equal(hits.at(-1).start,source.indexOf("value.title")+6)
  assert.ok(index.links.some(x => x.kind==="class" && x.name==="Book" && x.edit==="navigate" &&
    x.start===source.indexOf('Volume, "title"')))
})

test("KMR keeps merged declaration parts and distinguishes derived, fresh and ambiguous properties",t=>{
  const {make,put,service}=fixture(t)
  put(".kjs-idea/Book.export.d.mts",`export interface Book { title: string }
export interface Book { title: string; pages: number }
export class Album { get title(): string; set title(value: string) }`)
  const code=`import type {Book, Album} from "./Book.kt"
declare const book: Book, preview: Pick<Book,"title">, mixed: Book | Album
const summary = { title: book.title }
console.log(preview.title, summary.title, mixed.title)`
  make("references.ts",code)
  const result=service().index()
  const parts=owner=>result.parts.filter(p=>p.owner===owner && p.name==="title")
  assert.equal(new Set(parts("Book").map(x=>x.start)).size,2)
  assert.deepEqual(parts("Album").map(x=>x.role),["READ","WRITE"])
  const where=expr=>result.links.filter(l=>l.start===code.indexOf(expr)+expr.indexOf(".")+1)
  assert.deepEqual(where("summary.title"),[])
  assert.ok(where("preview.title")[0].projection)
  const mixed=where("mixed.title")
  assert.deepEqual(mixed.map(x=>x.owner).sort(),["Album","Book"])
  assert.ok(mixed.every(x=>x.edit==="uncertain" && x.projection===mixed[0].projection))
})

test("typed literal keys follow resolved keyof owners and generic call substitutions",t=>{
  const {make,service}=fixture(t)
  make("select.ts",`export function pick<T, K extends keyof T>(value:T,key:K) { return value[key] }
export type Field<T,K extends keyof T> = T[K]
export type Keys<T> = keyof T`)
  const text=`import {Book, current} from "./Book.kt"
import {pick as read, type Field, type Keys} from "./select"
interface Album { title:string }
declare const album: Album
const a: keyof Book = "title"
const b: Keys<Book> = "title"
type Name = Field<Book,"title">
type ByIndex = Book["title"|"pages"]
type Without = Omit<Book,"title">
const key = "title" satisfies keyof Book
const value = read(current(),"title")
const explicit = read<Book,"title">(current(),"title")
const mixed = read(Math.random() ? current() : album,"title")
const other = read(album,"title")
const independent: Keys<Album> = "title"
function noRelation(o:Book,k:string) { return k }
noRelation(current(),"title")
console.log("title")`
  const file=make("consumer.ts",text)
  const provider=service()
  const actual=index=>index.links.filter(x=>x.file===file && x.name==="title").map(x=>[x.start,x.edit])
  const occurrences=[...text.matchAll(/"title"/g)].map(m=>m.index+1)
  assert.deepEqual(actual(provider.index()),occurrences.slice(0,10).map((start,i)=>[start,i===9?"uncertain":"direct"]))
  const replaced=text.replace("value = read(current()","value = read(album    ")
  assert.deepEqual(actual(provider.index(new Map([[file,replaced]]))),actual(provider.index()).filter(([start])=>start!==occurrences[6]))
})

test("KMR follows only mapped members of an imported function, including a changed TS draft",t=>{
  const {make,service}=fixture(t)
  const code=`import type {Book} from "./Book.kt"
type View=Pick<Book,"title">
export function pick(book:Book): View { return book }
export function fresh(book:Book) { return {title:book.title} }
export function native(book:Book):Book { return book }`
  const file=make("summary.ts",code)
  const api=service({},file)
  const links=result=>result.returns.map(r=>[r.export,r.owner,r.name,r.edit])
  assert.deepEqual(links(api.index()),[["pick","Book","title","direct"]])
  assert.deepEqual(links(api.index(new Map([[file,code.replace('"title"','"pages"')]]))),[["pick","Book","pages","direct"]])
  assert.deepEqual(links(api.index()),[["pick","Book","title","direct"]])
})

test("KMR identities follow the original exported declaration across unsaved renames",t=>{
  const {root,make,service}=fixture(t)
  const kotlin=join(root,"src/Book.kt")
  const script=make("use.ts",'import {current} from "./Book.kt"; current().title')
  const api=service({origins:[[kotlin,"Book","property","title","books.Book.title","title"]]})
  const before=api.index().links.find(l=>l.kind==="property")
  assert.equal(before.firKey,"books.Book.title")
  const changes=[{module:"books",kotlin,owner:"Book",from:"title",to:"displayName"}]
  const after=api.index(new Map([[script,'import {current} from "./Book.kt"; current().displayName']]),changes)
    .links.find(l=>l.kind==="property")
  assert.equal(after.name,"displayName")
  assert.equal(after.firKey,before.firKey)
})

test("ordinary projected members provide physical navigation without acquiring rename ownership",t=>{
  const {make,service}=fixture(t)
  const code="export function printing() { return { publisher: 'press' } }"
  const file=make("publication.ts",code)
  const provider=service(undefined,file)
  const check=(index,text)=>{
    const member=index.navigation.find(n=>n.member==="publisher")
    assert.deepEqual(member,{module:file,export:"printing",member:"publisher",file,offset:text.indexOf("publisher")})
    assert.ok(!index.links.some(n=>n.name==="publisher"))
  }
  check(provider.index(),code)
  const draft="// 📚\n"+code
  check(provider.index(new Map([[file,draft]])),draft)
  check(provider.index(),code)
})

test("only a proven generic pass-through exports a forwarding edge, even after unsaved edits",t=>{
  const {make,service}=fixture(t)
  const code=`export function forward<T>(input: T): T { return (input) }
export const relay = <T>(x:T):T => x
export function identity<T>(x:T):T { return {...x} }
export function other<T>(x:T,y:T):T { return y }
export function replace<T>(x:T):T { x = {...x}; return x }
export function promise<T>(x:T):Promise<T> {return Promise.resolve(x)}
export declare function unknown<T>(x:T):T`
  const file=make("helpers.ts",code)
  const api=service({},file)
  const names=overlays=>api.index(overlays).forwarders.map(f=>f.export).sort()
  assert.deepEqual(names(),["forward","relay"])
  assert.deepEqual(names(new Map([[file,code.replace("(input)","{...input}")]])),["relay"])
  assert.deepEqual(names(),["forward","relay"])
})

test("Vue template and unsaved JS edits use the same UTF-16 offsets and release stale mappings",t=>{
  const {make,service}=fixture(t)
  const js=make("consumer.js",'import {current} from "virtual:kotlin"; current().title')
  const vueText=`<script setup lang="ts">
import type {Book} from './Book.kt'
defineProps<{book:Book}>()
</script>
<template><div>📖 {{ book.title }}</div></template>`
  const vue=make("Card.vue",vueText)
  const worker=service()
  const before=worker.index()
  assert.deepEqual(before.problems,[])
  const uses=index=>index.links.filter(h=>h.kind==="property").map(h=>[h.name,h.start])
  assert.deepEqual(uses(before),[["title",readFileSync(js,"utf8").indexOf("title")],["title",vueText.lastIndexOf('title')]])
  const next="\n"+vueText.replace("book.title","book.pages")
  const edited=worker.index(new Map([[js,"const book={title:'x'};book.title"],[vue,next]]))
  assert.deepEqual(uses(edited),[["pages",next.lastIndexOf('pages')]])
  assert.deepEqual(uses(worker.index()),uses(before))
  assert.equal(readFileSync(vue,"utf8"),vueText)
  const missing=service({adapters:{".vue":()=>{throw Error("unavailable")}}}).index()
  assert.match(missing.problems[0],/unavailable/)
  assert.equal(missing.links.filter(x=>x.file===js && x.name==="title").length,1)
})

test("FIR snapshots replace named exports for one environment and can be discarded",async t=>{
  for (const direct of [true,false]) {
    const {root,make,service}=fixture(t,direct)
    const path=join(root,".kjs-idea",direct?"Book.export.d.mts":"books.d.mts")
    const prefix='// 📚 UTF-16\r\ntype Local = number\r\n'
    const original=prefix+readFileSync(path,"utf8")+'\nexport declare const numberOfBooks: { get(): number };'
    writeFileSync(path,original)
    const text='import {current,latest} from "virtual:kotlin"; current().title; latest().edition'
    make("consumer.ts",text)
    const api=service()
    const [layout]=api.layout
    assert.equal(layout.file,path)
    assert.equal(layout.kotlin,direct?join(root,"src/Book.kt"):null)
    assert.deepEqual(layout.ranges.map(r=>[r.kind,r.name]),[
      ["class","Book"],["function","current"],["property","numberOfBooks"]])
    const normalized=original.replaceAll("\r\n","\n")
    assert.equal(normalized.slice(layout.ranges[1].start,layout.ranges[1].end),"export declare function current():Book")
    const messages=new EventEmitter()
    const channel=referenceChannel(messages,r=>messages.emit("result",r),[api])
    const run=async (revision,declarations)=>{
      const result=once(messages,"result")
      messages.emit("line",JSON.stringify({revision,declarations,overlays:{},renames:[]}))
      const [event]=await result
      assert.equal(event.revision,revision)
      return event.results[0].links.filter(x=>x.kind==="property").map(x=>x.name)
    }
    const changed='export declare class Book { get edition(): string }\nexport declare function latest(): Book'
    try {
      assert.deepEqual(await run(1,{}),["title"])
      assert.deepEqual(await run(2,{[path]:changed}),["edition"])
      assert.deepEqual(await run(3,{[path]:"export {}"}),[])
      assert.deepEqual(await run(4,{[path+".other"]:changed}),["title"])
      assert.equal(readFileSync(path,"utf8"),original)
    } finally { await channel.close() }
  }
})

test("a Kotlin draft invalidates direct TS consumers and barrels, preserving unrelated references",t=>{
  const {make,service,entries,put,root}=fixture(t)
  entries["src/Other.kt"]="Other.export.mjs"
  put(".kjs-idea/Other.export.d.mts","export declare class Other { get title(): number }")
  put(".kjs-idea/kt/src/Other.d.kt.ts",'export * from "../../Other.export.mjs"')
  const barrel=make("barrel.ts",'export {current as selected} from "./Book.kt"')
  const consumer=make("consumer.ts",'import {selected} from "./barrel"; selected().title; selected().edition')
  const other=make("other.ts",'import {Other} from "./Other.kt"; declare const value:Other; value.title')
  const api=service()
  const fields=r=>r.links.filter(l=>l.kind==="property").map(l=>l.owner+"."+l.name)
  assert.deepEqual(fields(api.index()),["Book.title","Other.title"])
  assert.deepEqual(api.scanned,[barrel,consumer,other])
  const drafts=new Map([[join(root,".kjs-idea/Book.export.d.mts"),
    "export declare class Book {get edition():number}\nexport declare function current():Book"]])
  assert.deepEqual(fields(api.index(new Map(),[],undefined,drafts)),["Book.edition","Other.title"])
  assert.deepEqual(api.scanned,[barrel,consumer])
  assert.deepEqual(fields(api.index()),["Book.title","Other.title"])
  assert.deepEqual(api.scanned,[barrel,consumer])
  const changed=api.index(new Map([[barrel,'export {Other as selected} from "./Other.kt"']]))
  assert.ok(!fields(changed).includes("Book.title"))
  assert.deepEqual(api.scanned,[barrel,consumer])
  assert.deepEqual(fields(api.index()),["Book.title","Other.title"])
  assert.deepEqual(api.scanned,[barrel,consumer])
  api.index(new Map([[barrel,'export {current as selected} from "./Book.kt"; declare global { interface Window { other:number } }']]))
  assert.deepEqual(new Set(api.scanned),new Set([barrel,consumer,other]))
})

test("an added export invalidates a former lookup miss through a cycle without rescanning peers",t=>{
  const {make,service}=fixture(t)
  const left=make("left.ts",'export * from "./right"; export const unrelated=true')
  const right=make("right.ts",'export {unrelated} from "./left"')
  const caller=make("caller.ts",'import {selected} from "./left"; selected().title')
  const peer=make("peer.ts",'import {current} from "./Book.kt"; current().title')
  const provider=service()
  const reads=r=>r.links.filter(x=>x.name==="title").map(x=>x.file).sort()
  assert.deepEqual(reads(provider.index()),[peer])
  const draft='export {unrelated} from "./left"; export {current as selected} from "./Book.kt"'
  assert.deepEqual(reads(provider.index(new Map([[right,draft]]))),[caller,peer].sort())
  assert.deepEqual(new Set(provider.scanned),new Set([left,right,caller]))
  assert.deepEqual(reads(provider.index()),[peer])
  assert.deepEqual(new Set(provider.scanned),new Set([left,right,caller]))
})

test("a first export has an empty IDE route without changing the Kotlin build manifest",t=>{
  const {root,make,entries,put}=fixture(t)
  const kotlin=put("src/nested/Reader.kt","package app")
  const index=put(".kjs-idea/kt-modules.json",JSON.stringify(entries))
  const base=join(root,".kjs-idea")
  const compiled=join(base,"books.d.mts")
  const routes=liveEntries(root,[kotlin,join(root,"src/Book.kt"),resolve(root,"..","not-owned.kt")],base,"books.d.mts")
  assert.deepEqual(JSON.parse(readFileSync(index,"utf8")),entries)
  assert.deepEqual(Object.keys(routes),["src/Book.kt","src/nested/Reader.kt"])
  const input=make("probe.ts",`import {draft as direct} from "./nested/Reader.kt"
import {draft as aggregate} from "virtual:kotlin"
direct(); aggregate()`)
  const provider=sourceProvider(projectAt(root),[input],compiled,routes)
  t.after(()=>provider.dispose())
  const {file}=provider.layout.find(d=>d.kotlin===kotlin)
  const baseline=readFileSync(file,"utf8")
  assert.ok(!baseline.includes("draft"))
  assert.equal(provider.index().links.length,0)
  const result=provider.index(new Map(),[],undefined,new Map([[file,"export declare function draft():string"]]))
  assert.ok(result.links.filter(x=>x.name==="draft" && x.kotlin===kotlin).length>=2)
  assert.equal(provider.index().links.length,0)
  assert.equal(readFileSync(file,"utf8"),baseline)
})

test("a document adapter maps a virtual script back to real, optionally read-only ranges",t=>{
  const {make,service} = fixture(t)
  const file = make("View.card","title")
  const prefix = 'import {current} from "./Book.kt";current().'
  const adapter = ts => ({
    project(file,text) {
      return {id:file+".ts",snapshot:ts.ScriptSnapshot.fromString(prefix+text),
        range(start,end) {
          if (start>=prefix.length) return {start:start-prefix.length,end:end-prefix.length,editable:false}
        }}
    },
    dispose(){}
  })
  const index = service({adapters:{".card":adapter}}).index()
  assert.deepEqual(index.problems,[])
  assert.deepEqual(index.links.map(x=>[x.file,x.start,x.end,x.edit]),[[file,0,5,"uncertain"]])
})

test("module exports and TS re-export navigation use only physical source targets",t=>{
  const {make,service}=fixture(t,false)
  const ts=make("source.ts","export function label(value:string) {return value}")
  const reexport=make("index.ts",'export {label as format} from "./source"')
  const file=make("index.js",'import {current} from "virtual:kotlin/books"; current().title')
  const index=service().index()
  const hit=index.links.find(x=>x.name==="title")
  assert.equal(hit.kotlin,null)
  assert.equal(hit.file,file)
  assert.deepEqual(index.navigation.find(x=>x.module===reexport),{module:reexport,export:"format",file:ts,offset:16})
})

test("an unsaved Kotlin rename changes the in-memory declaration, not the generated file",t=>{
  const {root,make,service}=fixture(t)
  const before='import {current} from "./Book.kt"; current().title'
  const file=make("read.ts",before), declaration=join(root,".kjs-idea/Book.export.d.mts")
  const unchanged=readFileSync(declaration,"utf8")
  const worker=service()
  const uses=index=>index.links.filter(x=>x.kind==="property").map(x=>[x.original,x.name])
  const rename={module:"books",kotlin:join(root,"src/Book.kt"),owner:"Book",from:"title",to:"displayName"}
  const edit=new Map([[file,before.replace("title","displayName")]])
  assert.deepEqual(uses(worker.index()),[["title","title"]])
  assert.deepEqual(uses(worker.index(edit,[{...rename,module:"other"}])),[])
  assert.deepEqual(uses(worker.index(edit,[rename])),[["title","displayName"]])
  assert.deepEqual(uses(worker.index()),[["title","title"]])
  assert.equal(readFileSync(declaration,"utf8"),unchanged)
})
