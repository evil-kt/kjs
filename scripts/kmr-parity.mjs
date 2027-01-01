// Reproduce the pre-KMR kjs feature matrix. Stages share the same checkout
// and run serially: several IDE tests own the same sandbox and Vite cache.
import {spawnSync} from "node:child_process"
import {mkdirSync,readFileSync,readdirSync,writeFileSync} from "node:fs"
import {join,resolve} from "node:path"
import {kmrVersion} from "../tool/kmr.mjs"

const root=resolve(import.meta.dirname,"..")
const pkg=JSON.parse(readFileSync(join(root,"package.json"),"utf8"))
const baseline="5ec21da"
const node=(...args)=>({command:process.execPath,args})
const npm=script=>({command:process.platform==="win32"?"npm.cmd":"npm",args:["run",script]})
const tests=dir=>node("--test","--test-concurrency=1","--test-reporter=tap",
  ...readdirSync(join(root,dir)).filter(f=>f.endsWith(".test.mjs")).sort().map(f=>join(dir,f)))
const installed=env=>({...node("scripts/idea.mjs","test","--installed"),env})
const ide=Object.keys(pkg.scripts).filter(name=>name==="test:idea" || name.startsWith("test:idea:"))
  .filter(name=>!["test:idea:installed","test:idea:language"].includes(name))

const groups={
  core:[npm("build:cli"),tests("test"),node("scripts/type-oracle.mjs"),npm("test:fir-types"),
    node("benchmarks/vue-types/run.mjs"),node("benchmarks/vue-types/fir.mjs"),node("benchmarks/vue-types/verify.mjs")],
  integration:[npm("pack:maven"),npm("pack:npm"),tests("integration")],
  incremental:[npm("test:fir"),npm("test:fir:shared"),npm("test:ir"),npm("test:files:verify"),
    npm("test:abi:verify"),npm("test:tree:verify")],
  idea:ide.map(npm),
  packages:[npm("pack:idea:installed"),node("scripts/npm-release.mjs","verify"),node("scripts/idea-release.mjs"),
    tests("integration/preview"),installed({}),installed({KJS_TEST_EDITOR:"1"}),installed({KJS_TEST_LANGUAGE:"1"}),
    installed({KJS_TEST_REFERENCES:"1",KJS_TEST_KMR:"1",KJS_TEST_FLOW:"1",KJS_TEST_CALLS:"1",KJS_TEST_HIGHER:"1",
      KJS_TEST_CONTAINERS:"1",KJS_TEST_SLOTS:"1"})]
}
const requested=process.argv.slice(2)
if (requested.length===1 && requested[0]==="--list") {
  for(const [name,cases] of Object.entries(groups)) console.log(name,cases.map(c=>c.args.join(" ")))
  process.exit(0)
}
const selected=requested.length ? [...new Set(requested)] : Object.keys(groups)
for (const group of selected) if (!Object.hasOwn(groups,group)) throw Error("Unknown KMR test group "+group)
const dir=join(root,".kjs/kmr-parity")
mkdirSync(dir,{recursive:true})
const report={baseline,kmrVersion,selected,results:[],complete:false}
const save=()=>writeFileSync(join(dir,"result.json"),JSON.stringify(report,null,2)+"\n")
save()
for(const group of selected) for(const task of groups[group]) {
  const start=Date.now()
  const name=[group,task.args.join(" "),...Object.keys(task.env??{})].join(" ")
  console.log("[kmr]",name)
  const env={...process.env}
  for(const key of Object.keys(env)) if (key.startsWith("KJS_TEST_") || key.startsWith("KJS_VERIFY_")) delete env[key]
  if(task.env) {
    // Installed consumers only have the contents of the npm and IDEA archives.
    delete env.KMR_HOME
    Object.assign(env,task.env)
  }
  // Windows 不能直接通过 spawnSync 执行 npm.cmd。由 npm 启动时复用当前 CLI。
  const npmPath=task.command==="npm.cmd" && env.npm_execpath
  const run=npmPath ? spawnSync(process.execPath,[npmPath,...task.args],{env,cwd:root,stdio:"inherit"}) :
    spawnSync(task.command,task.args,{env,cwd:root,stdio:"inherit"})
  report.results.push({name,ms:Date.now()-start,status:run.status,signal:run.signal})
  save()
  if (run.error) throw run.error
  if (run.status!==0) throw Error("Failed "+name)
}
report.complete=selected.length===Object.keys(groups).length
save()
console.log("[kmr] passed",selected.join(", "),"against",baseline)
