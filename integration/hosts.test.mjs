import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"

const repo=resolve(import.meta.dirname,"..")
const cli=join(repo,"bin/kjs.mjs")
const vite=join(repo,"node_modules/vite/bin/vite.js")

test("native Vite, kjs vite and standalone ESM share cycles, re-exports, state and class identity",t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-hosts-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(file,value)=>{
    mkdirSync(dirname(join(root,file)),{recursive:true})
    writeFileSync(join(root,file),typeof value==="string"?value:JSON.stringify(value))
  }
  const run=(...args)=>execFileSync(process.execPath,args,{cwd:root,encoding:"utf8",stdio:"pipe"})
  const read=file=>readFileSync(join(root,file),"utf8")
  put("package.json",{name:"hosts",type:"module",dependencies:{labels:"*"}})
  put("node_modules/labels/package.json",{name:"labels",version:"1.0.0",type:"module",exports:"./index.js"})
  put("node_modules/labels/index.js",'export function label(){return "library"}')
  put("node_modules/labels/index.d.ts","export function label():string")
  put("kotlin.json",{platform:"browser"})
  put("src/count.js","let n=0;export function next(){return ++n}")
  put("src/barrel.ts",'export {next} from "./count.js"')
  put("src/api.ts",`import {Book} from "./Book.kt"
import {next} from "./count.js"
export function make():Book {return new Book("book"+next())}`)
  put("src/Book.kt",`import local.barrel.next
import local.api.make
import npm.labels.label
class Book(val title:String)
fun create():Book = make()
fun summary():String = label() + next().toInt()`)
  put("src/main.ts",`import {Book,create,summary} from "virtual:kotlin"
import {Book as Direct} from "./Book.kt"
export {Book,create,summary,Direct}`)
  const config=plugin=>put("vite.config.mjs",`import {kotlinJs} from "${pathToFileURL(join(repo,"tool/vite.mjs"))}"
    const verify={name:"verify",configResolved(c) {
      if(c.plugins.filter(p=>p.name==="kjs:kotlin-js").length!==1)throw Error("expected one kjs plugin")
    }}
    export default {plugins:[verify,${plugin?"kotlinJs()":""}],build:{lib:{entry:"src/main.ts",formats:["es"],fileName:()=>"books.mjs"}}}`)
  const output=".kjs/current"
  const verify=(entry,checkDirect)=>assert.equal(run("--input-type=module","-e",`
    import * as m from "./${entry}"
    const book=m.create()
    console.log(book instanceof m.Book,${checkDirect?"m.Direct===m.Book":"true"},book.title,m.summary())
  `).trim(),"true true book1 library2")
  let dts
  for (const native of [true,false,"implicit"]) {
    config(native!=="implicit")
    run(...(native===true?[vite,"build"]:[cli,"vite","build"]))
    verify("dist/books.mjs",true)
    const file=read(output+"/kotlin_app/Book.export.d.mts")
    assert.match(file,/create\(\): Book/)
    if (dts) assert.equal(file,dts)
    dts=file
  }
  run(cli,"compile")
  assert.equal(read(output+"/kotlin_app/Book.export.d.mts"),dts)
  for (const name of readdirSync(join(root,output),{recursive:true}).filter(n=>n.endsWith(".mjs")))
    assert.doesNotMatch(read(output+"/"+name),/virtual:k(?:js|otlin)/)
  verify(output+"/app.mjs",false)
})
