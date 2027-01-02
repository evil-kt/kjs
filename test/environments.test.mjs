import assert from "node:assert/strict"
import {zipSync} from "fflate"
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { tmpdir } from "node:os"
import test from "node:test"
import { initialize } from "../tool/init.mjs"
import { environmentsAt, projectAt, matches, sources, affectedEnvironments } from "../tool/project.mjs"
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
  assert.equal(p.tools.runtime, "auto")
  assert.deepEqual(p.tools.platforms, ["kotlin", "es"])
  assert.deepEqual(typeContext(p).options.lib, ["lib.es2022.d.ts"])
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

test("each environment resolves its Java pin relative to the declaring config", t => {
  const {root,put,config}=app(t)
  const base=put("config/base.json",{java:"../toolchains/jdk 21"})
  const file=config([
    {name:"app",include:["app/**"],extends:"config/base.json"},
    {name:"scripts",include:["scripts/**"],extends:"config/base.json",java:"./bin/java"}
  ])
  const before=environmentsAt(root)
  assert.equal(before[0].tools.java,join(root,"toolchains/jdk 21"))
  assert.equal(before[1].tools.java,join(root,"bin/java"))
  put("config/base.json",{java:"./other"})
  assert.deepEqual([...affectedEnvironments(before,environmentsAt(root),base)],["app"])
  for (const java of ["","  ",null,42]) {
    config({java})
    assert.throws(()=>projectAt(root),/java/)
  }
  rmSync(file)
  put("package.json",{name:"demo",kjs:{module:"demo",java:"./legacy/jdk"}})
  const legacy=projectAt(root).tools.java
  assert.equal(legacy,join(root,"legacy/jdk"))
  assert.ok(initialize(root))
  assert.equal(projectAt(root).tools.java,legacy)
})

test("initialization preserves explicit platforms and the legacy browser default", t => {
  for (const platform of ["kotlin", "none", "browser", [], ["node", "bun"]]) {
    const { root } = app(t)
    const file = join(root, "kotlin.json")
    assert.equal(initialize(root, { platform }), true)
    const original = readFileSync(file, "utf8")
    assert.deepEqual(JSON.parse(original).platform, platform)
    assert.equal(initialize(root), false)
    assert.equal(readFileSync(file, "utf8"), original)
  }

  const { root, put } = app(t)
  put("package.json", { name:"legacy", kjs:{module:"existing"} })
  initialize(root)
  const config = JSON.parse(readFileSync(join(root, "kotlin.json"), "utf8"))
  assert.equal(config.name, "existing")
  assert.equal(config.platform, "browser")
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

test("managed coroutine selection follows KLIB dependencies and keeps unrelated environments isolated", t=>{
  const {root,config,put}=app(t)
  put("base.json",{platform:"kotlin",coroutines:true,dependencies:[]})
  const core={name:"core",include:["core/*.kt"],extends:"base.json",output:{type:"klib"}}
  const main={name:"app",include:["app/*.kt"],platform:"browser",dependsOn:["core"]}
  const other={name:"other",extends:"base.json",include:["other/*.kt"],coroutines:false}
  config([main,core,other])
  const graph=environmentsAt(root)
  assert.deepEqual(graph.map(p=>[p.name,p.tools.coroutines]),[["core",true],["app",true],["other",false]])
  assert.ok(graph.every(p=>!p.tools.packages.length))
  assert.deepEqual(graph.map(p=>p.perFile),[false,true,true])
  assert.deepEqual(graph.map(p=>p.tools.sharedStdlib?.name),[undefined,"@evil-kt/stdlib","@evil-kt/stdlib"])
  config([core,{...main,coroutines:false}])
  assert.throws(()=>environmentsAt(root),/disables coroutines required by core/)
  for (const env of [{},{platform:"none"},{platform:"kotlin",compilerOptions:{version:"2.4.21"}},
      {platform:"kotlin",compilerOptions:{target:"es5"}}]) {
    config({...env,coroutines:true})
    assert.throws(()=>projectAt(root),/coroutines requires/)
  }
  config({platform:"kotlin",coroutines:"latest"})
  assert.throws(()=>projectAt(root),/coroutines.*boolean/)
  config({platform:"none",output:{stdlib:"shared"}})
  assert.throws(()=>projectAt(root),/output.stdlib has been removed/)
})

test("ESM links files to the standard library by default, leaving whole-program optimizations to the host",t=>{
  const {root,config}=app(t)
  for(const target of ["es2015","es2020"]) {
    config({platform:"kotlin",compilerOptions:{target}})
    const p=projectAt(root)
    assert.equal(p.perFile,true)
    assert.equal(p.tools.perFile,true)
    assert.equal(p.tools.sharedStdlib.name,"@evil-kt/stdlib")
    assert.equal(p.tools.sharedStdlib.perFile,join(root,"node_modules/@evil-kt/stdlib/dist/per-file.mjs"))
  }
  config({platform:"browser",compilerOptions:{freeCompilerArgs:["-Xir-per-module"]}})
  const module=projectAt(root)
  assert.equal(module.perFile,false)
  assert.equal(module.tools.sharedStdlib.name,"@evil-kt/stdlib")
  for (const type of ["klib","check"]) {
    config({platform:"kotlin",output:{type}})
    assert.equal(projectAt(root).tools.sharedStdlib,undefined)
    assert.equal(projectAt(root).perFile,false)
  }
  for(const flag of ["-Xir-dce","-Xir-dce=true","-Xir-minimized-member-names"]) {
    config({platform:"kotlin",compilerOptions:{freeCompilerArgs:[flag]}})
    assert.throws(()=>projectAt(root),/JS bundler/)
  }
})

test("platform identity is the file, distinct providers must have distinct names",t=>{
  const {root,config,put}=app(t)
  put("package.json",{dependencies:{"@scope/host":"1"},kjs:{platforms:{local:"./local.json"}}})
  put("node_modules/@scope/host/package.json",{name:"@scope/host",version:"1",kjs:{platforms:{ui:"./ui.json"}}})
  put("node_modules/@scope/host/ui.json",{name:"display",extends:"es",compilerOptions:{target:"es2020"}})
  put("local.json",{name:"display",extends:"kotlin"})
  config({platform:["#local","@scope/host#ui"],dependencies:[],ksp:[],plugins:[],compilerPlugins:[]})
  assert.throws(()=>projectAt(root),/Conflicting platform 'display'.*local.json.*ui.json/)
  put("local.json",{name:"screen",extends:"kotlin",compilerOptions:{target:"es2015",main:"noCall"}})
  config({platform:["web","browser","#local","./local.json","@scope/host#ui"],dependencies:[],output:{type:"application"}})
  const p=projectAt(root)
  assert.deepEqual(p.platform.names,["kotlin","es","dom","browser","screen","display"])
  assert.deepEqual(p.tools.packages,[])
  assert.equal(p.tools.compilerOptions.target,"es2020")
  assert.equal(p.tools.compilerOptions.main,"noCall")
  assert.equal(p.platform.notes.filter(s=>s.includes("already included")).length,2)
  assert.match(p.platform.notes.at(-1),/target.*ui.json.*local.json/)
  put("local.json",{name:"web"})
  assert.throws(()=>projectAt(root),/reserved platform.*web.*local.json/)
  put("local.json",{name:"screen",extends:["none","es"]})
  assert.throws(()=>projectAt(root),/combine.*none.*local.json/)
  put("node_modules/@scope/host/ui.json",{name:"display",extends:"./base.json"})
  put("node_modules/@scope/host/base.json",{name:"base",extends:"#ui"})
  config({platform:"@scope/host#ui"})
  assert.throws(()=>projectAt(root),/Circular platform.*ui.json.*base.json.*ui.json/)
})

test("colliding platform module aliases fail before one silently replaces the other", t=>{
  const {root,config,put}=app(t)
  put("host.json",{name:"host",bindings:{modules:["node:fs/promises","node:fs_promises"]}})
  config({platform:"./host.json"})
  assert.throws(()=>projectAt(root),/Conflicting bindings.modules.*fs_promises.*fs\/promises/)
})

test("environment invalidation follows the resolved graph, including removal, transitive dependents and shared inputs",t=>{
  const {root,put,config}=app(t)
  const common=put("base.json",{platform:"kotlin",compilerOptions:{sourceMap:false}})
  const one={name:"one",extends:"./base.json",include:["a/**"]}
  const two={name:"two",dependsOn:["one"],include:["b/**"]}
  const three={name:"three",dependsOn:["two"],include:["c/**"]}
  const sibling={name:"sibling",extends:"base.json",include:["d/**"],compilerOptions:{sourceMap:false}}
  const path=config([three,two,one,sibling])
  const before=environmentsAt(root)
  put("base.json",{platform:"kotlin",compilerOptions:{sourceMap:true}})
  const changed=environmentsAt(root)
  assert.deepEqual([...affectedEnvironments(before,changed,common)],["one","two","three"])
  config([one,two,sibling])
  assert.deepEqual([...affectedEnvironments(changed,environmentsAt(root),path)],["three"])
  config([one,two,sibling,three])
  assert.deepEqual([...affectedEnvironments(changed,environmentsAt(root),path)],[])
  assert.equal(affectedEnvironments(changed,environmentsAt(root),join(root,"package-lock.json")).size,4)
})

test("localKlibs resolve against their declaring file, deduplicate and isolate the environment", t=>{
  const {root,config,put}=app(t)
  const archive=detail=>zipSync({"default/manifest":Buffer.from("unique_name=upstream\nbuiltins_platform=JS\n"+detail)})
  const file=put("upstream/lib.klib","")
  writeFileSync(file,archive("a=1"))
  put("upstream/ignored.jar","no executable plugins")
  put("config/shared.json",{platform:"kotlin",localKlibs:["../upstream","../upstream/lib.klib"]})
  config([{name:"web",extends:"config/shared.json",include:["web/*.kt"]},
    {name:"other",platform:"kotlin",include:["other/*.kt"]}])
  const graph=environmentsAt(root,{inspect:true})
  const web=graph.find(p=>p.name==="web")
  assert.equal(web.localKlibs.length,1)
  assert.equal(web.localKlibs[0].path,file)
  assert.ok(web.watches.includes(file))
  assert.ok(web.watches.includes(dirname(file)))
  assert.deepEqual([...affectedEnvironments(graph,graph,file)],["web"])
  assert.equal(web.tools.packages.length,0)
  writeFileSync(join(root,"upstream/conflict.klib"),archive("a=2"))
  assert.throws(()=>environmentsAt(root,{inspect:true}),/Conflicting KLIB upstream/)
  config({localKlibs:["upstream/ignored.jar"]})
  assert.throws(()=>projectAt(root),/localKlibs.*packaged/)
  config({localKlibs:["absent.klib"]})
  assert.throws(()=>projectAt(root),/localKlibs.*absent.klib/)
})
