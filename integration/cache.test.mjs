import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"

const cli = resolve(import.meta.dirname, "../bin/kjs.mjs")
function app(t, config) {
  const root = mkdtempSync(join(tmpdir(),"kjs-cache-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,"src"))
  writeFileSync(join(root,"package.json"),'{"type":"module","private":true}')
  writeFileSync(join(root,"kotlin.json"),JSON.stringify(config))
  writeFileSync(join(root,"src/Book.kt"),'fun title() = "Book"')
  const run = (...args)=>execFileSync(process.execPath,args,{cwd:root,encoding:"utf8",stdio:"pipe"})
  return {root,compile:()=>run(cli,"compile","--offline"),
    verify:path=>assert.equal(run("--input-type=module","-e",`import { title } from "./${path}";console.log(title())`).trim(),"Book")}
}

test("offline compile verifies the whole output before reporting a cache hit", t=>{
  const {root,compile,verify}=app(t,{name:"app",platform:"node",compilerOptions:{sourceMap:true},
    output:{dir:"dist",includeKlib:true},typescript:{api:"src/api.ts"}})
  writeFileSync(join(root,"src/api.ts"),"export function ok(): boolean { return true }")
  const out=join(root,".kjs/current")
  const impl="kotlin_app/Book.mjs"
  compile()
  const paths=JSON.parse(readFileSync(join(out,"artifacts.json"))).files.map(([file])=>file)
  for(const path of [impl,"app.mjs","app.klib","app.d.mts","kt-modules.json","kt/src/Book.d.kt.ts",
    "bindings/Local.kt","kotlin_app/Book.export.mjs","kotlin_app/Book.export.d.mts"]) assert.ok(paths.includes(path),path)
  assert.ok(paths.some(f=>f.endsWith(".map")))
  rmSync(join(out,impl))
  assert.doesNotMatch(compile(),/cache hit/)
  verify(".kjs/current/app.mjs")
  const file=join(out,"bindings/Local.kt")
  const bytes=readFileSync(file)
  writeFileSync(file,Buffer.alloc(bytes.length,45))
  assert.doesNotMatch(compile(),/cache hit/)
  assert.deepEqual(readFileSync(file),bytes)
  rmSync(join(root,"dist",impl))
  assert.match(compile(),/cache hit/)
  verify("dist/app.mjs")
  assert.ok(existsSync(join(root,"dist/app.klib")))
  rmSync(join(out,"kt-modules.json"))
  writeFileSync(join(root,"src/Book.kt"),"fun broken( =")
  assert.throws(compile,/Book.kt/)
  verify("dist/app.mjs")
})

test("damage in one environment leaves the other environment warm",t=>{
  const {root,compile,verify}=app(t,[
    {name:"web",platform:"browser",include:["src/**"]},
    {name:"app",platform:"node",include:["src/**"]}
  ])
  compile()
  const module=".kjs/modules/web/current/web.mjs"
  writeFileSync(join(root,module),"export {}")
  assert.equal(compile().match(/cache hit/g)?.length,1)
  verify(module)
  assert.equal(compile().match(/cache hit/g)?.length,2)
})
