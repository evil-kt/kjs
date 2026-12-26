import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import test from "node:test"

const cli=resolve(import.meta.dirname,"../bin/kjs.mjs")
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),"kjs-outputs-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const write=(file,data)=>{
    mkdirSync(dirname(join(root,file)),{recursive:true})
    writeFileSync(join(root,file),typeof data==="string"?data:JSON.stringify(data))
  }
  write("package.json",{name:"test-app",type:"module"})
  const run=(...args)=>execFileSync(process.execPath,args,{cwd:root,encoding:"utf8",stdio:"pipe"})
  const snapshot=()=>readdirSync(join(root,"dist"),{recursive:true}).sort().map(name=>{
    const file=join(root,"dist",name)
    const stat=statSync(file,{bigint:true})
    return [name,stat.mtimeNs,stat.isFile() && readFileSync(file)]
  })
  return {write,run,snapshot,root}
}

test("check and failed multi-environment builds leave the standalone distribution unchanged",t=>{
  const {root,write,run,snapshot}=fixture(t)
  write("kotlin.json",["app","worker"].map(name=>({name,platform:"node",include:[name+"/**"],
    output:{dir:"dist",includeKlib:true}})))
  write("app/Book.kt",'fun title()="book"')
  write("worker/Read.kt",'fun read()=1')
  run(cli,"check","--env","app")
  assert.ok(!existsSync(join(root,"dist")))
  run(cli,"compile","--env","app")
  for(const file of ["app.mjs","app.klib","app.d.mts","kotlin_app/Book.mjs","kotlin_app/Book.export.mjs"])
    assert.ok(existsSync(join(root,"dist",file)),file)
  assert.ok(!existsSync(join(root,"dist/worker.mjs")))
  run(cli,"build")
  const execute=()=>run("--input-type=module","-e",'import {title} from "./dist/app.mjs"; console.log(title())').trim()
  assert.equal(execute(),"book")
  assert.ok(existsSync(join(root,"dist/worker.mjs")))
  const before=snapshot()
  write("app/Book.kt",'fun title()="new"')
  run(cli,"check")
  assert.deepEqual(snapshot(),before)
  write("worker/Read.kt","fun broken( =")
  assert.throws(()=>run(cli,"build"),/Read.kt/)
  assert.deepEqual(snapshot(),before)
  assert.equal(execute(),"book")
  write("worker/Read.kt","fun read()=1")
  run(cli,"compile")
  assert.equal(execute(),"new")
})

test("the Vite build retains its last bundle on a TS check failure",t=>{
  const {root,write,run,snapshot}=fixture(t)
  write("kotlin.json",{platform:"browser"})
  write("src/Book.kt",'fun title()="book"')
  write("src/main.ts",'import {title} from "./Book.kt"; console.log(title())')
  write("index.html",'<script type="module" src="/src/main.ts"></script>')
  run(cli,"build")
  assert.ok(existsSync(join(root,"dist/index.html")))
  const before=snapshot()
  write("src/main.ts",'import {title} from "./Book.kt"; console.log(title().email)')
  assert.throws(()=>run(cli,"build"),/TS2339/)
  assert.deepEqual(snapshot(),before)
})
