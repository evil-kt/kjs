import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import { zipSync, strToU8 } from "fflate"
import { inspectKotlinPackages, resolveKotlinPackages } from "../lib/packages.js"
import { projectAt } from "../tool/project.mjs"

const klib = (name, extra = "", platform = "JS") => zipSync({
  "default/manifest": strToU8(`unique_name=${name}\nbuiltins_platform=${platform}\n${extra}`),
})
const service = "META-INF/services/"
const provider = "com.google.devtools.ksp.processing.SymbolProcessorProvider"
const registrar = "org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar"
const jar = (role, entry) => zipSync(role ? { [service + role]: strToU8(entry) } : { "util.class": new Uint8Array() })
function workspace(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kjs-npm-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = join(root, "apps/example")
  const put = (path, value) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, value instanceof Uint8Array ? value : JSON.stringify(value))
  }
  const install = (name, kjs, extras = {}, base = root) => {
    const dir = join(base, "node_modules", name)
    put(join(dir, "package.json"), { name, version: "1.2.3", exports: {}, kjs, ...extras })
    return dir
  }
  put(join(app, "package.json"), { kjs: {} })
  return { root, app, put, install }
}

test("KLIB discovery follows nested dependencies, hoisted peers and cycles without running JS", t => {
  const { app, root, install, put } = workspace(t)
  const pkg = install("@demo/view", { format: 1, libraries: ["./lib"] }, {
    dependencies: { widget: "*" }, peerDependencies: { common: "*" }, main: "./bad.js",
  })
  put(join(pkg, "bad.js"), "throw new Error('must not execute')")
  const bytes = klib("org.example\\:view")
  put(join(pkg, "lib/view.klib"), bytes)
  const nested = install("widget", { format: 1, libraries: ["./widget.klib"] },
    { dependencies: { "@demo/view": "*" } }, pkg)
  put(join(nested, "widget.klib"), klib("widget"))
  const shared = install("common", { format: 1, libraries: ["./shared.klib"] })
  put(join(shared, "shared.klib"), bytes)
  install("widget", { format: 100 })
  install("ordinary", undefined, { dependencies: { ignored: "*" } }, root)
  const config = { dependencies: { "@demo/view": "*", ordinary: "*" }, optionalDependencies: { missing: "*" } }
  const result = resolveKotlinPackages(app, config)
  assert.deepEqual(result.flatMap(x => x.libraries.map(lib => lib.module)), ["org.example:view", "widget"])
  assert.equal(result.length, 3)
  put(join(shared, "shared.klib"), klib("org.example\\:view", "abi_version=99"))
  assert.throws(() => resolveKotlinPackages(app, config), /Conflicting KLIB org.example:view/)
})

test("JVM providers are opt-in, classified from service files, and keep support jars on each classpath", t => {
  const { app, install, put } = workspace(t)
  const pkg = install("widgets", { format: 1, processors: ["./processing", "./support.jar"],
    compilerPlugins: ["./build.jar", "./support.jar"] })
  const support = jar()
  put(join(pkg, "processing/a.jar"), support)
  put(join(pkg, "processing/z.jar"), jar(provider, "# demo\nsample.Processor # ok\n"))
  put(join(pkg, "build.jar"), jar(registrar, "sample.Plugin\n"))
  put(join(pkg, "support.jar"), support)
  const config = { devDependencies: { widgets: "*" }, kjs: { packages: [{}] } }
  put(join(app, "package.json"), config)
  const [report] = inspectKotlinPackages(app)
  assert.equal(report.trustedPlugins, false)
  assert.deepEqual(report.processors[0].providers, ["sample.Processor"])
  assert.throws(() => projectAt(app), /trustedPlugins/)
  config.kjs.trustedPlugins = ["widgets"]
  put(join(app, "package.json"), config)
  const [found] = projectAt(app).tools.packages
  assert.deepEqual(found.processors.flatMap(f => f.providers), ["sample.Processor"])
  assert.equal(found.processors.length, 2)
  assert.deepEqual(found.compilerPlugins.flatMap(f => f.providers), ["sample.Plugin"])
  assert.equal(found.compilerPlugins.length, 2)
  put(join(pkg, "build.jar"), jar(provider, "sample.Wrong"))
  assert.throws(() => projectAt(app), /CompilerPluginRegistrar/)
})

test("workspace packages can be symlinked, individual artifacts cannot escape their package", t => {
  const { app, root, put } = workspace(t)
  const lib = join(root, "packages/widgets")
  const manifest = join(lib, "package.json")
  const link = join(root, "node_modules/widgets")
  mkdirSync(dirname(link), { recursive: true })
  const config = { dependencies: { widgets: "*" } }
  const setup = (files, options = {}) => put(manifest, {
    name: "widgets", kjs: { format: 1, libraries: files, ...options },
  })
  setup(["./lib.klib"])
  put(join(lib, "lib.klib"), klib("example"))
  symlinkSync(lib, link, process.platform==="win32" ? "junction" : "dir")
  const read = () => resolveKotlinPackages(app, config)
  assert.equal(read()[0].libraries[0].module, "example")
  setup(["./lib.klib"], { integrity: { "lib.klib": read()[0].libraries[0].sha256, "missing.klib": "missing" } })
  assert.throws(read, /Missing declared artifacts/)
  setup(["./lib.klib"], { integrity: { "lib.klib": "wrong" } })
  assert.throws(read, /SHA-256 mismatch/)
  setup(["./lib.klib"], { kotlin: "0.0" })
  assert.throws(read, /Unsupported kotlin version/)
  setup(["./lib.klib"], { format: 2 })
  assert.throws(read, /Unsupported kjs package format/)
  setup(["./../escape.klib"])
  assert.throws(read, /package-relative/)
  if (process.platform==="win32") {
    put(join(root,"outside/escape.klib"),klib("outside"))
    symlinkSync(join(root,"outside"),join(lib,"link"),"junction")
    setup(["./link/escape.klib"])
  } else {
    put(join(root, "escape.klib"), klib("outside"))
    symlinkSync(join(root, "escape.klib"), join(lib, "escape.klib"))
    setup(["./escape.klib"])
  }
  assert.throws(read, /Invalid package path/)
  setup(["./lib.klib"])
  put(join(lib, "lib.klib"), klib("wrongTarget", "", "NATIVE"))
  assert.throws(read, /Kotlin\/JS KLIB/)
})

test("the four selection lists are independent across installs and upgrades",t=>{
  const {app,put,install}=workspace(t)
  const roles={dependencies:"libraries",ksp:"processors",compilerPlugins:"compilerPlugins",plugins:"plugins"}
  const pkg={dependencies:{first:"*",second:"*"}}
  const add=(name,version)=>{
    const dir=install(name,{format:1,libraries:["./lib.klib"],processors:["./ksp.jar"],
      compilerPlugins:["./compiler.jar"],plugins:["./bind.mjs"]},{version})
    put(join(dir,"lib.klib"),klib(name))
    put(join(dir,"ksp.jar"),jar(provider,name+".Processor"))
    put(join(dir,"compiler.jar"),jar(registrar,name+".Plugin"))
    writeFileSync(join(dir,"bind.mjs"),"throw Error('inspection must not load plugins')")
  }
  add("first","1.0.0")
  add("second","1.0.0")
  for(const [option,role] of Object.entries(roles)) {
    for(const values of [undefined,[],["first"]]) {
      const read=()=>resolveKotlinPackages(app,pkg,{platforms:["kotlin"],[option]:values})
      for(const version of ["1.0.0","2.0.0"]) {
        add("second",version)
        const packages=read()
        for(const field of Object.values(roles)) {
          const names=packages.filter(p=>p[field]?.length).map(p=>p.name)
          assert.deepEqual(names,field===role && values ? values : ["first","second"],option+" "+field)
        }
      }
    }
  }
  assert.throws(()=>resolveKotlinPackages(app,pkg,{platforms:["kotlin"],trustedPlugins:["first"]}),
    /second.*ksp.*compilerPlugins.*plugins.*trustedPlugins/)
})

test("linked workspace packages resolve physical peers once, preserving separate versions and traces", t=>{
  const {root,app,put,install}=workspace(t)
  const shared=join(root,"packages","linked")
  put(join(shared,"package.json"),{name:"linked",version:"1.0.0",dependencies:{widgets:"*"},
    kjs:{format:1,plugins:["./entry.mjs"]}})
  put(join(shared,"entry.mjs"),"not executed")
  const bridge=install("bridge",{format:1},{dependencies:{linked:"*"}})
  for (const dir of [bridge,app]) {
    mkdirSync(join(dir,"node_modules"),{recursive:true})
    symlinkSync(shared,join(dir,"node_modules/linked"),process.platform==="win32" ? "junction" : "dir")
  }
  const widget=(base,version,module)=>{
    const where=install("widgets",{format:1,libraries:["./api.klib"]},{version},base)
    put(join(where,"api.klib"),klib(module))
    return where
  }
  const first=widget(shared,"1.0.0","v1"),second=widget(app,"2.0.0","v2")
  const config={dependencies:{linked:"*",widgets:"*",bridge:"*"}}
  const trace=[]
  const read=()=>resolveKotlinPackages(app,config,{platforms:[]},true,item=>trace.push(item))
  const entries=read()
  assert.deepEqual(entries.flatMap(p=>p.plugins ?? []),[join(shared,"entry.mjs")])
  assert.deepEqual(entries.filter(p=>p.name==="widgets").map(p=>p.version),["1.0.0","2.0.0"])
  assert.deepEqual(entries.flatMap(p=>p.libraries.map(l=>l.module)),["v1","v2"])
  assert.equal(trace.find(row=>row.roles.package==="already-visited").version,"1.0.0")
  assert.deepEqual(trace.filter(row=>row.name==="widgets").map(row=>row.via),[["bridge","linked"],[]])
  put(join(second,"api.klib"),klib("v1","different"))
  assert.throws(read,e=>/Conflicting KLIB v1.*widgets@1\.0\.0.*widgets@2\.0\.0/.test(e.message) &&
    e.message.includes(first) && e.message.includes(second))
})

test("duplicate service classes from different JARs cannot silently take precedence",t=>{
  const {root,app,install,put}=workspace(t)
  const outer=install("bridge",{format:1},{dependencies:{widgets:"*"}})
  // Reuse the actual archive. Two zipSync calls can record different timestamps.
  const current=jar(provider,"test.Processor")
  const setup=(base,version,archive)=>{
    const dir=install("widgets",{format:1,processors:["./processor.jar"]},{version},base)
    put(join(dir,"processor.jar"),archive)
  }
  const read=()=>resolveKotlinPackages(app,{dependencies:{bridge:"*",widgets:"*"}},{platforms:[]})
  setup(root,"2.0.0",current)
  setup(outer,"1.0.0",jar(provider,"test.Processor\n# V1"))
  assert.throws(read,/Conflicting processors provider test.Processor.*widgets@1\.0\.0.*widgets@2\.0\.0/)
  setup(outer,"2.0.0",current)
  assert.equal(read().flatMap(p=>p.processors).length,1)
})
