import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { tmpdir } from "node:os"
import test from "node:test"
import { initialize } from "../tool/init.mjs"
import { environmentsAt, projectAt, matches, sources } from "../tool/project.mjs"
import { projectApi } from "../tool/api.mjs"
import { createInference } from "../tool/infer.mjs"
import { typeContext } from "../tool/typescript.mjs"
import { resolveKotlinPackages } from "../lib/packages.js"

function app(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kjs environments-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function put(name, data) {
    const path = join(root, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof data === "string" ? data : JSON.stringify(data))
    return path
  }
  put("package.json", {name:"app"})
  const config = env => put("kotlin.json", env)
  return { root, put, config }
}

test("initialization is idempotent and the implicit platform differs from generated defaults", t => {
  const { root, config, put } = app(t)
  assert.equal(initialize(root, { version: "2.4.21" }), true)
  assert.equal(initialize(root, { version: "2.5.0" }), false)
  const p = projectAt(root)
  assert.equal(p.tools.kotlin, "2.4.21")
  assert.deepEqual(p.tools.platforms, ["kotlin"])
  for (const value of [{}, {platform:"none"}, {platform:[]}]) {
    config(value)
    assert.deepEqual(projectAt(root).tools.platforms, [])
  }
  config({platform:["none","browser"]})
  assert.throws(() => projectAt(root), /combine/)
  config({compilerPlugns:[]})
  assert.throws(() => projectAt(root), /compilerPlugns/)
  config({compilerOptions:{version:"3.8.0"}})
  assert.throws(() => projectAt(root), /Unsupported kotlin/)
  config({platform:"web"})
  put("src/One.kt","class One")
  assert.deepEqual(projectAt(join(root,"src")).platform.names, ["kotlin","es","dom","browser"])
})

test("source ranges, extends paths, topological dependencies, friends and overlapping environments", t => {
  const { root, put, config } = app(t)
  const file = put("src/One.kt","class One")
  const excluded = put("src/spec/One.kt","class One")
  put("shared/Common.kt","internal fun test() = 1")
  put("config/base.json", { platform:"./tools.json", ksp:["ignored"], exclude:["../src/spec/**"],
    compilerOptions:{languageVersion:"2.3",optIn:["a.b.C"]} })
  put("config/tools.json", {name:"tools", extends:"kotlin", compilerOptions:{target:"es2020"}})
  const first = { name:"one", include:["src/**/*.kt"], extends:"config/base.json", ksp:[],
    dependsOn:["common"],friends:["common"],compilerOptions:{target:"es2015"} }
  const common = {name:"common",include:["shared/*.kt"],output:{type:"klib"},platform:"kotlin"}
  config([first,common,{...first,name:"two"}])
  const projects = environmentsAt(root)
  assert.deepEqual(projects.map(p=>p.name),["common","one","two"])
  const [shared,one,two] = projects
  assert.deepEqual(one.tools.platforms,["kotlin","tools"])
  assert.deepEqual(one.tools.friends,[shared.klib])
  assert.equal(one.tools.compilerOptions.target,"es2015")
  assert.deepEqual(one.tools.compilerOptions.optIn,["a.b.C"])
  assert.deepEqual(one.config.ksp,[])
  assert.deepEqual(sources(one).kotlin,[file])
  assert.equal(matches(one,excluded),false)
  assert.equal(matches(two,file),true)
  assert.notEqual(one.output,two.output)
  config([first,{...common,dependsOn:["one"]}])
  assert.throws(()=>environmentsAt(root),/Circular dependsOn/)
  config([common,common])
  assert.throws(()=>environmentsAt(root),/Duplicate environment/)
  config([{name:"test"}])
  assert.throws(()=>environmentsAt(root),/include/)
  config({extends:"./base.json"})
  put("base.json",{extends:"kotlin.json"})
  assert.throws(()=>projectAt(root),/Circular environment/)
})

test("named local and npm platforms, package-relative extends and globals", t => {
  const { root, put, config } = app(t)
  put("package.json",{dependencies:{"@sample/host":"*"},kjs:{platforms:{preview:"./preview.json"}}})
  put("preview.json",{name:"preview",extends:["@sample/host#editor","es"]})
  put("node_modules/@sample/host/package.json",{name:"@sample/host",kjs:{platforms:{default:"./runtime.json",editor:"./editor.json"}}})
  put("node_modules/@sample/host/runtime.json",{name:"host",extends:["kotlin","es"],types:["./api.d.ts"],bindings:{globals:["engine"]}})
  put("node_modules/@sample/host/api.d.ts","declare const engine: { version: string }")
  put("node_modules/@sample/host/editor.json",{name:"editor",extends:"#default"})
  config({platform:["#preview","@sample/host"]})
  const p = projectAt(root)
  assert.deepEqual(p.platform.names,["kotlin","es","host","editor","preview"])
  assert.match(projectApi(p).ambient,/val `version`: String/)
  put("node_modules/@sample/host/editor.json",{extends:"../escape.json"})
  put("node_modules/@sample/escape.json",{name:"bad"})
  assert.throws(()=>projectAt(root),/escapes package/)
  put("preview.json",{extends:"#preview"})
  assert.throws(()=>projectAt(root),/Circular platform/)
})

test("each plugin role is selected independently, requires filters auto-discovery", () => {
  const root = resolve("examples/kvue-vite")
  const pkg = JSON.parse(readFileSync(join(root,"package.json")))
  const name = "@icecreamqaq/kvue"
  const select = opts => resolveKotlinPackages(root,pkg,{platforms:["dom"],...opts})
  const [all] = select({})
  assert.deepEqual([all.libraries.length, all.processors.length, all.compilerPlugins.length],[3,5,2])
  assert.deepEqual(select({platforms:["node"]}),[])
  assert.throws(()=>select({platforms:["node"],ksp:[name]}),/requires platform dom/)
  assert.deepEqual(select({dependencies:[], ksp:[],compilerPlugins:[]}),[])
  const [processors] = select({dependencies:[],ksp:[name],compilerPlugins:[]})
  assert.deepEqual([processors.libraries.length,processors.processors.length,processors.compilerPlugins.length],[0,5,0])
  assert.equal(processors.hmr,undefined)
  assert.throws(()=>select({ksp:["missing"]}),/Missing processors/)
  assert.throws(()=>select({trustedPlugins:[]}),/trustedPlugins/)
  assert.equal(select({ksp:[],compilerPlugins:[]})[0].libraries.length,3)
})

test("TS projection workers use the environment types and bind objects and node: modules", t => {
  const {root,config,put}=app(t)
  put("src/api.ts","export const engine = { version: '1' }")
  for(const [platform,good,bad] of [["browser","document.title","process.version"],["node","process.version","document.title"],["bun","Bun.version","document.title"]]) {
    config({platform,typescript:{api:"src/api.ts",npm:platform==="node"?{fs:{package:"node:fs",exports:["existsSync"]}}:{}}})
    const p=projectAt(root)
    const api=projectApi(p)
    assert.match(api.kotlin,/external val `engine`/)
    if(platform==="node")assert.match(api.npm.get("fs"),/existsSync/)
    const check = expr=>createInference("export declare function read(): typeof "+expr,p.root,typeContext(p))
    const service=check(good)
    assert.deepEqual(service.infer("read",[]).type,["String"])
    service.dispose()
    assert.throws(()=>check(bad),/Cannot find name|Property .* does not exist/)
  }
})
