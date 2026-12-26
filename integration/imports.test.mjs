import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync, readdirSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join, dirname, resolve } from "node:path"
import { compileProject } from "../tool/compile.mjs"
import { developmentSession } from "../tool/index.mjs"

const read = path => readFileSync(path,"utf8")
function app(t) {
  const cache = resolve(import.meta.dirname,"../.kjs")
  mkdirSync(cache,{recursive:true})
  const root = mkdtempSync(join(cache,"kotlin imports "))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put = (name,value) => {
    const path = join(root,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof value==="string"?value:JSON.stringify(value))
  }
  put("package.json",{name:"demo",type:"module"})
  return {root,put}
}

test("Kotlin imports isolate equal exports across local TS, JS, a scoped npm subpath and node: modules",async t=>{
  const {root,put} = app(t)
  put("package.json",{name:"demo",type:"module",dependencies:{"@sample/text-lib":"1.0.0","js-only":"1.0.0"}})
  const lib = "node_modules/@sample/text-lib/"
  put(lib+"package.json",{name:"@sample/text-lib",type:"module",version:"1.0.0",
    exports:{"./strings":{types:"./strings.d.ts",default:"./strings.js"}}})
  put(lib+"strings.d.ts","export function label(value: boolean): string")
  put(lib+"strings.js",'export function label(v) {return v ? "yes" : "no"}')
  put("node_modules/js-only/package.json",{name:"js-only",type:"module",version:"1.0.0",exports:"./index.js"})
  put("node_modules/js-only/index.js",`/** @param {string} text */
    export function wrap(text){return {label:"["+text+"]"}}`)
  put("src/state.ts","let n=0; export function next(): number {return ++n}")
  put("src/a.ts",`import { next } from "./state.js"
    export function label(x: string) { return { text:x+next() } }
    export function unused() { return false }`)
  put("src/b/index.js",`import { next } from "../state.js"
    /** @param {number} x */
    export function label(x) { return { sum:x+next() } }`)
  const source = `@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package demo
import local.a.label as fromA
import local.b.label as fromB
import npm.\`@sample\`.\`text-lib\`.strings.label as flag
import npm.\`js-only\`.wrap
import node.path.basename as fileName
@JsExport fun display(): String {
    val text: String = fromA("a").text
    val current: Double = fromB(10.0).sum
    return text + "/" + current.toInt() + "/" + wrap(flag(true)).label + "/" + fileName("dir/file")
}`
  put("src/Demo.kt",source)
  for (const perFile of [false,true]) {
    const dir = perFile ? "out-files" : "out-module"
    put("kotlin.json",{name:"demo",platform:"node",output:{type:"library",dir},
      compilerOptions:{freeCompilerArgs:perFile?[]:["-Xir-per-module"]}})
    await compileProject(root)
    const result = execFileSync(process.execPath,["--input-type=module","-e",
      "import { display } from './"+dir+"/demo.mjs'; console.log(display())"],{cwd:root,encoding:"utf8"})
    assert.equal(result.trim(),"a1/12/[yes]/file")
    const bindings = join(root,".kjs/current/bindings")
    assert.doesNotMatch(readdirSync(bindings).map(f=>read(join(bindings,f))).join(""),/unused/)
    assert.equal((await compileProject(root)).changed,false)
  }
  put("src/Demo.kt",source.replace('fromA("a").text','fromA("a").sum').replace("wrap(flag(true))","wrap(3)"))
  await assert.rejects(compileProject(root),error=>{
    assert.match(error.message,/unresolved reference 'sum'/i)
    assert.match(error.message,/TS2345/)
    return true
  })
})

test("a resident build refreshes the imported subset even with no TS edits, including after a failed change",async t=>{
  const {root,put}=app(t)
  put("kotlin.json",{platform:"browser",compilerOptions:{freeCompilerArgs:["-Xir-per-file"]}})
  put("src/left.ts","export function item() {return { text:'left' }}")
  put("src/right.ts","export function item() {return { count:2 }}")
  const source = (module,field) => `@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package screen
import local.${module}.item
@JsExport fun result() = item().${field}`
  put("src/Main.kt",source("left","text"))
  const session = developmentSession(root)
  const types = join(root,".kjs/dev/kotlin_app/screen/Main.export.d.mts")
  try {
    const first = await session.build()
    assert.match(read(types),/result\(\): string/)
    assert.deepEqual(Object.values(first.localModules),[join(root,"src/left.ts")])
    put("src/Main.kt",source("right","text"))
    await assert.rejects(session.build(),/unresolved reference 'text'/i)
    assert.match(read(types),/result\(\): string/)
    put("src/Main.kt",source("right","count"))
    const second = await session.build()
    assert.match(read(types),/result\(\): number/)
    assert.deepEqual(Object.values(second.localModules),[join(root,"src/right.ts")])
    put("src/Main.kt",source("right","count")+" + 1")
    assert.equal((await session.build()).stats.fir,"resident")
    put("src/Main.kt",source("right","count").replace(".item\n",".missing\n"))
    await assert.rejects(session.build(),e=>e.location?.line===3 && /missing/.test(e.message))
  } finally { await session.close() }
})
