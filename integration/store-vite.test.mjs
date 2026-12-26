import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { join,resolve } from "node:path"
import { tmpdir } from "node:os"
import test from "node:test"
import { extract } from "tar"
import { build } from "vite"
import { developmentSession } from "../tool/index.mjs"
import { kotlinJs } from "../tool/vite.mjs"

const repo=resolve(import.meta.dirname,"..")
const read=f=>readFileSync(f,"utf8")

test("Vite links the native store and the resident compiler keeps its declaration contract",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-store-files-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const trace=process.env.KJS_STOCK_COMPILER==="1" && join(root,"backend.tsv")
  if (trace) {
    const old=process.env.KJS_BACKEND_TRACE
    process.env.KJS_BACKEND_TRACE=trace
    t.after(()=>{ if(old===undefined) delete process.env.KJS_BACKEND_TRACE; else process.env.KJS_BACKEND_TRACE=old })
  }
  const demo=join(repo,"examples/native-store")
  cpSync(join(demo,"src"),join(root,"src"),{recursive:true})
  const runtime=join(root,"node_modules/@evil-kt/stdlib")
  mkdirSync(runtime,{recursive:true})
  await extract({file:join(repo,"examples/klib/consumer/vendor/evil-kt-stdlib-0.0.1-2.5.0.tgz"),cwd:runtime,strip:1})
  const json=(name,obj)=>writeFileSync(join(root,name+".json"),JSON.stringify(obj))
  json("package",{name:"book-store",type:"module",dependencies:{"@evil-kt/stdlib":"0.0.1-2.5.0"}})
  json("kotlin",{...JSON.parse(read(join(demo,"kotlin.json"))),platform:"browser",
    output:{type:"library"}})
  const entry=join(root,"src/entry.ts")
  writeFileSync(entry,`import { demo,edit } from "./Main.kt"
import BookStore from "./store.js"
const rows=demo()
export const result=[Array.isArray(rows),edit(rows[0]).title,new BookStore(rows).find(4)===rows[0]]`)
  const output=await build({root,configFile:false,logLevel:"error",plugins:[kotlinJs()],
    build:{lib:{entry,formats:["es"]},write:false,minify:true}})
  const chunk=[output].flat().flatMap(x=>x.output).find(c=>c.isEntry)
  assert.equal(chunk.moduleIds.filter(id=>id.endsWith("/src/store.ts")).length,1)
  assert.equal(chunk.moduleIds.filter(id=>id.endsWith("/@evil-kt/stdlib/dist/stdlib.mjs")).length,1)
  const linked=await import("data:text/javascript;base64,"+Buffer.from(chunk.code).toString("base64"))
  assert.deepEqual(linked.result,[true,"KJS",true])
  const main=join(root,"src/Main.kt"), original=read(main)
  // Compare the real cold and resident output byte for byte. Exported
  // functions follow local declarations in this source, so deserializing
  // in source order would also change the first use of ESM dependencies.
  const previous=process.env.KJS_VERIFY_FIR
  process.env.KJS_VERIFY_FIR="1"
  t.after(()=>{
    if (previous===undefined) delete process.env.KJS_VERIFY_FIR
    else process.env.KJS_VERIFY_FIR=previous
  })
  const session=developmentSession(root)
  try {
    const cold=await session.build({})
    const types=read(cold.types)
    const target=join(root,".kjs/dev/kotlin_store/shelf/Main.mjs")
    const before=read(target)
    const stages=trace && read(trace)
    writeFileSync(main,original.replace('typed.get("title")','typed.get("email")'))
    await assert.rejects(session.build({}),/TS2345.*email/)
    assert.equal(read(target),before)
    if (trace) assert.equal(read(trace),stages,"a rejected FIR edit must not enter the backend")
    writeFileSync(main,original.replace('Book(4, "kjs")','Book(4, "updated".uppercase())'))
    const changed=await session.build({})
    assert.equal(changed.stats.fir,"resident")
    assert.equal(changed.stats.backend,"resident")
    assert.deepEqual(changed.stats.files,["Main.kt"])
    assert.deepEqual(changed.changedModules,[target])
    assert.equal(read(changed.types),types)
    assert.match(read(target),/updated/)
    if (trace) {
      const rows=read(trace).trim().split("\n").map(row=>row.split("\t"))
      const expected=["beforeExports","afterSuspendBridges","beforeJs"]
      for(const mode of ["cold","prime","update","verify"]) {
        const phases=rows.filter(([kind,,path])=>kind===mode && path.endsWith("Main.kt")).map(([,phase])=>phase)
        assert.deepEqual(phases,mode==="verify"?expected.concat(expected):expected,mode)
      }
      assert.ok(rows.filter(([kind])=>kind==="update").every(([, ,path])=>path.endsWith("Main.kt")))
    }
  } finally {await session.close()}
})
