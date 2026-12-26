import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join, resolve, dirname } from "node:path"
import { tmpdir } from "node:os"
import { compileProject } from "../tool/compile.mjs"
import { developmentSession, projectAt } from "../tool/index.mjs"
import { pathToFileURL } from "node:url"

const repo = resolve(import.meta.dirname, "..")
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kjs env-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (file, content) => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content))
  }
  put("package.json", {name:"test-project", type:"module",private:true})
  return {root,put}
}

test("a 2.4.21 browser session rebuilds through its standalone compiler",async t=>{
  const {root,put}=fixture(t)
  put("kotlin.json",{name:"compat",platform:"browser",compilerOptions:{version:"2.4.21"}})
  const dev=developmentSession(root)
  t.after(()=>dev.close())
  for(const value of ["before","after"]) {
    put("src/App.kt",`fun label():String = "${value}"`)
    assert.equal(projectAt(root,{dev:true}).hmr,false)
    const result=await dev.build({})
    // A new Node process also reloads the entry's per-file dependencies.
    const script=`import {label} from ${JSON.stringify(pathToFileURL(result.js).href)}; console.log(label())`
    assert.equal(execFileSync(process.execPath,["--input-type=module","-e",script],{encoding:"utf8"}).trim(),value)
  }
})

test("two Kotlin versions execute the same TS call with isolated Node outputs", async t => {
  const {root,put}=fixture(t)
  const versions=["2.4.21","2.5.0"]
  put("kotlin.json",versions.map((version,i)=>({
    name:"variant"+i,platform:"node",include:["src/**/*.kt"],exclude:["src/Excluded.kt"],
    compilerOptions:{version,generateDts:false},output:{type:"application",dir:"dist"},
    typescript:{api:"src/api.ts"}
  })))
  put("src/api.ts",'export function label(version: string): string {return "TS/"+version}')
  put("src/Main.kt",'import dev.kjs.tables.label\nfun main() { println(label(KotlinVersion.CURRENT.toString())) }')
  put("src/Excluded.kt","broken Kotlin")
  const {results}=await compileProject(root,{all:true})
  for(const [i,build] of results.entries()) {
    const file=join(root,"dist",build.name+".mjs")
    assert.equal(execFileSync(process.execPath,[file],{encoding:"utf8"}).trim(),"TS/"+versions[i])
    assert.equal(build.types,undefined)
  }
  assert.equal((await compileProject(root,{env:"variant0"})).changed,false)
  put("src/api.ts",'export function label(version: string): string {return "changed/"+version}')
  const next=await compileProject(root,{env:"variant0"})
  assert.equal(execFileSync(process.execPath,[next.js],{encoding:"utf8"}).trim(),"changed/2.4.21")
})

test("none and check mode do not inject Kotlin stdlib or publish JS", async t => {
  const {root,put}=fixture(t)
  put("kotlin.json",{name:"bare",platform:"none",output:{type:"check"}})
  put("src/Check.kt","fun next(x: Int): Int = x + 1")
  await assert.rejects(compileProject(root),error=>{
    assert.match(error.message,/unresolved reference 'Int'/i)
    assert.match(error.message,/bare:.*"kotlin".*"none"/)
    return true
  })
  put("kotlin.json",{platform:"kotlin",output:{type:"check"}})
  const result=await compileProject(root)
  assert.equal(result.js,undefined)
  assert.equal(result.klib,undefined)
  assert.ok(!existsSync(join(root,".kjs/current/app.mjs")))
})

test("kjs vite bootstraps vite.config.kt and resolves a named Kotlin module", t => {
  const {root,put}=fixture(t)
  put("kotlin.json",[
    {name:"client",include:["client/**/*.kt"],platform:"browser"},
    {name:"vite",include:["vite.config.kt"],platform:"node",ksp:[],compilerPlugins:[]}
  ])
  put("vite.config.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
@JsExport fun config(): dynamic = js("({ build: { outDir: 'from-kotlin' } })")`)
  put("client/View.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
@JsExport fun label(): String = "Kotlin module"`)
  put("index.html",`<script type="module">import {label} from "virtual:kotlin/client"; document.title=label()</script>`)
  execFileSync(process.execPath,[join(repo,"bin/kjs.mjs"),"vite","build"],{cwd:root,stdio:"inherit"})
  assert.match(readFileSync(join(root,"from-kotlin/index.html"),"utf8"),/assets\//)
})

test("missing ES declarations preserve TS2318 and explain how to recover",async t=>{
  const {root,put}=fixture(t)
  put("src/Main.kt","fun answer()=42")
  put("src/api.ts","export function values():number[] {return [42]}")
  const config={name:"minimal",platform:"kotlin",typescript:{api:"src/api.ts"}}
  put("kotlin.json",config)
  await assert.rejects(compileProject(root),error=>{
    assert.match(error.message,/TS2318/)
    assert.match(error.message,/minimal:.*"es".*tsconfig/)
    return true
  })
  put("kotlin.json",{...config,platform:["kotlin","es"]})
  assert.ok((await compileProject(root)).js)
})
