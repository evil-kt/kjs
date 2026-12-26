import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, dirname, resolve } from "node:path"
import test from "node:test"

const cli=resolve(import.meta.dirname,"../bin/kjs.mjs")
function run(cwd,...args) {
  return JSON.parse(execFileSync(process.execPath,[cli,...args],{cwd,encoding:"utf8",stdio:"pipe"}))
}

test("explain tracks configuration overrides, npm chains and independent role decisions without loading plugins",t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-explain-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(file,value)=>{
    const path=join(root,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof value==="string"?value:JSON.stringify(value))
    return path
  }
  put("package.json",{name:"demo",dependencies:{ui:"1.0.0"},optionalDependencies:{unused:"*"}})
  put("node_modules/ui/package.json",{name:"ui",version:"1.0.0",kjs:{format:1},dependencies:{widgets:"*"}})
  put("node_modules/widgets/package.json",{name:"widgets",version:"1.0.0",kjs:{
    format:1,requires:["dom"],plugins:["./index.mjs"],processors:["./not-installed.jar"]}})
  put("node_modules/widgets/index.mjs","throw Error('must not run')")
  const base=put("settings/base.json",{platform:"./host.json",trustedPlugins:[],ksp:[],plugins:[],
    compilerOptions:{target:"es2015"},kspOptions:{key:"test-sensitive-value"}})
  const host=put("settings/host.json",{name:"host",extends:"browser",types:["./host.d.ts"]})
  const types=put("settings/host.d.ts","declare const hostName: string")
  const env=put("kotlin.json",[{name:"client",include:["src/**"],extends:"settings/base.json",
    compilerOptions:{target:"es2020"},plugins:["widgets"]},{name:"server",include:["server/**"],platform:"node"}])
  const data=run(root,"env","--env","client","--explain")
  assert.ok(!JSON.stringify(data).includes("test-sensitive-value"))
  const {explanation,options}=data[0]
  assert.deepEqual(explanation.settings["compilerOptions.target"],[base,env])
  assert.equal(options.target,"es2020")
  assert.deepEqual(explanation.types.find(t=>t.path===types).from,[host])
  assert.equal(explanation.platforms.find(p=>p.name==="host").via,base)
  assert.equal(explanation.packages.find(pkg=>pkg.name==="unused").roles.package.decision,"optional-missing")
  const [client,server]=run(root,"why","widgets")
  assert.deepEqual(client.packages[0].via,["ui"])
  assert.deepEqual(client.packages[0].roles.plugins,{decision:"untrusted",configuredBy:env,blockedBy:base})
  assert.deepEqual(client.packages[0].roles.ksp,{decision:"excluded",configuredBy:base})
  assert.deepEqual(server.packages[0].missingPlatforms,["dom"])
  assert.equal(server.packages[0].roles.plugins.decision,"missing-platform")
  assert.equal(run(root,"deps","--env","client")[0].trustedPlugins,false)
  assert.equal(run(root,"deps","--explain","--env","client")[0].explanation.packages.length,3)
  assert.throws(()=>run(root,"why","not-found"),e=>e.status===1 && !JSON.parse(e.stdout)[0].matched)
  assert.ok(!existsSync(join(root,".kjs")))
})

test("why resolves actual KVUE KLIBs, KSP providers and Vue re-exported declarations",()=>{
  const root=resolve(import.meta.dirname,"../examples/kvue-vite")
  const why=query=>run(root,"why",query)[0]
  const kvue=why("@icecreamqaq/kvue")
  assert.equal(kvue.packages[0].roles.ksp.decision,"discovered")
  assert.equal(kvue.artifacts[0].libraries.length,3)
  const processor=kvue.artifacts[0].processors.flatMap(a=>a.providers)[0]
  assert.equal(why(processor).packages[0].name,"@icecreamqaq/kvue")
  assert.equal(why(kvue.artifacts[0].libraries[0].module).matched,true)
  const ref=why("vue#Ref").symbol
  assert.equal(ref.status,"resolved")
  assert.match(ref.declarations[0].path,/@vue[/\\]reactivity.*\.d\.ts/)
  assert.ok(ref.declarations[0].line>0)
  assert.throws(()=>why("vue#MissingKjsExport"),e=>e.status===1 && JSON.parse(e.stdout)[0].symbol.status==="unknown-export")
  assert.equal(why("@evil-kt/stdlib").runtimes[0].source,"managed")
})
