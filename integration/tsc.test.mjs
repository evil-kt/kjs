import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"

const repo=resolve(import.meta.dirname,"..")
const cli=join(repo,"bin/kjs.mjs")
const tsc=join(repo,"node_modules/typescript/bin/tsc")
const vite=join(repo,"node_modules/vite/bin/vite.js")
const mappings={allowArbitraryExtensions:true,rootDirs:[".","./.kjs/ts/app/current/kt"],
  paths:{"virtual:kotlin":["./.kjs/ts/app/current/app.d.mts"],"@/*":["./src/*"]}}
const options={target:"ES2022",module:"ESNext",moduleResolution:"bundler",noEmit:true,strict:true,
  types:[],...mappings}
const caller=`import {current} from "./Book.kt"
import {Book} from "virtual:kotlin"
import {show} from "@/show"
const book: Book = current()
console.log(show(book.title))
`
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),"kjs-tsc-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const write=(file,data)=>{
    const path=join(root,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof data==="string"?data:JSON.stringify(data))
  }
  write("package.json",{name:"test-tsc",type:"module"})
  write("kotlin.json",{platform:"browser",output:{dir:"lib"}})
  write("src/Book.kt",'class Book(val title:String)\nfun current()=Book("Hello")')
  write("src/show.ts","export const show=(s:string)=>s")
  write("src/main.ts",caller)
  const run=(...args)=>execFileSync(process.execPath,args,{cwd:root,encoding:"utf8",stdio:"pipe"})
  return {root,write,run,prepare:()=>run(cli,"types","--offline")}
}

test("standalone tsc gets current Kotlin declarations including errors and removals",t=>{
  const {root,write,run,prepare}=fixture(t)
  const config={compilerOptions:options,include:["src"]}
  write("tsconfig.json",config)
  const check=()=>run(tsc,"--noEmit")
  assert.throws(check,e=>e.stdout.includes("TS2307"))
  assert.match(prepare(),/virtual:kotlin\/app/)
  check()
  assert.equal(readFileSync(join(root,"tsconfig.json"),"utf8"),JSON.stringify(config))
  assert.ok(!existsSync(join(root,"lib")))
  write("src/main.ts",caller.replace("book.title","book.email"))
  prepare()
  assert.throws(check,e=>/main\.ts.*TS2339.*email/.test(e.stdout))
  write("src/main.ts",caller)
  write("src/Book.kt",'class Book(val id:Int)\nfun current()=Book(1)')
  prepare()
  assert.throws(check,e=>/TS2339.*title/.test(e.stdout))
  renameSync(join(root,"src/Book.kt"),join(root,"src/Moved.kt"))
  prepare()
  assert.throws(check,e=>/TS2307.*Book.kt/.test(e.stdout))
  rmSync(join(root,"src/Moved.kt"))
  assert.throws(prepare,/No Kotlin sources/)
  assert.throws(check,e=>/TS2307.*virtual:kotlin/.test(e.stdout))
})

test("cold referenced app supports tsc -b followed by native vite build",t=>{
  const {root,write,run,prepare}=fixture(t)
  write("tsconfig.json",{files:[],references:[{path:"./tsconfig.app.json"}]})
  write("kotlin.json",[{name:"app",platform:"browser",include:["src/**"],typescript:{config:"tsconfig.app.json"}},
    {name:"tools",platform:"node",include:["tools/**"]}])
  write("tools/Info.kt",'fun info()="ok"')
  write("index.html",'<script type="module" src="/src/main.ts"></script>')
  write("vite.config.mjs",`import {kotlinJs} from "${pathToFileURL(join(repo,"tool/vite.mjs"))}"
    export default {resolve:{alias:{"@":${JSON.stringify(join(root,"src"))}}},plugins:[kotlinJs()]}`)
  write("tsconfig.app.json",{compilerOptions:{...options,paths:{...options.paths,
    "virtual:kotlin/tools":["./.kjs/ts/tools/current/tools.d.mts"]}},include:["src"]})
  write("src/main.ts",caller+'import {info} from "virtual:kotlin/tools"\nconsole.log(info())')
  assert.match(prepare(),/virtual:kotlin\/tools/)
  run(tsc,"-b")
  run(vite,"build")
  assert.ok(existsSync(join(root,"dist/index.html")))
})
