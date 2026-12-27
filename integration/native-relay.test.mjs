import test from "node:test"
import assert from "node:assert/strict"
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from "node:fs"
import {join} from "node:path"
import {tmpdir} from "node:os"
import {fileURLToPath,pathToFileURL} from "node:url"
import {nativeContractFixture} from "../scripts/native-contract-fixture.mjs"
import {compileProject} from "../tool/compile.mjs"
import {projectionLibraries} from "../tool/klib.mjs"

test("a kjs KLIB re-exports native types without the KMP or kjs producer sources", {timeout:180000},async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),"native-relay-")))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const lib=await nativeContractFixture(dir,{legacy:true})
  const project=(name,dependencies,kt)=>{
    const root=join(dir,name)
    const put=(file,value)=>writeFileSync(join(root,file),typeof value==="string"?value:JSON.stringify(value))
    mkdirSync(join(root,"src"),{recursive:true})
    put("package.json",{name,type:"module",dependencies:{...Object.fromEntries(Object.keys(dependencies).map(dep=>[dep,"1.0.0"])),vue:"*"}})
    put("kotlin.json",{name,platform:["kotlin","es"],output:{type:"library",dir:"dist",includeKlib:true},
      compilerOptions:{freeCompilerArgs:["-Xir-per-module"]}})
    put("src/Public.kt",kt)
    for (const [module,path] of Object.entries(dependencies)){
      mkdirSync(join(root,"node_modules",module,"lib"),{recursive:true})
      put("node_modules/"+module+"/package.json",{name:module,version:"1.0.0",kjs:{format:1,libraries:["./lib"]}})
      copyFileSync(path,join(root,"node_modules",module,"lib",module+".klib"))
    }
    for(const pkg of ["vue","@vue"])symlinkSync(fileURLToPath(new URL("../node_modules/"+pkg,import.meta.url)),join(root,"node_modules",pkg),"junction")
    return root
  }
  const relay=project("relay",{bridge:lib},`package provider
import bridge.wrap
import dev.kjs.jsObject
fun make() = wrap(wrap(2))
fun record() = jsObject("count" to make())
fun fields() = bridge.columns(bridge.shallow(jsObject("count" to wrap(2))))
`)
  await compileProject(relay)
  const binary=join(relay,"dist/relay.klib")
  const index=projectionLibraries([binary])
  assert.match(JSON.stringify(index),/externalType/)
  assert.ok(!JSON.stringify(index).includes(dir))
  const consumer=project("consumer",{bridge:lib,relay:binary},`package user
import provider.make as original
import provider.record
import bridge.Handle
import bridge.wrap
private fun <T> keep(t:T):T = t
fun expose() = keep(original())
fun fromField() = keep(provider.fields().count)
fun delegated():Handle<Int> {
    val handle = record().count
    var n by keep(handle)
    n++
    check(wrap(handle) === handle)
    return handle
}
`)
  rmSync(relay,{recursive:true,force:true})
  const legacy=project("oldreader",{bridge:lib,legacy:join(dir,"legacy/klib/legacy.klib")},
    "fun result() = legacy.twice()")
  rmSync(lib)
  const built=await compileProject(consumer)
  const api=await import(pathToFileURL(built.js))
  assert.equal(api.expose().value,2)
  assert.equal(api.fromField().value,2)
  assert.equal(api.delegated().value,3)
  await assert.rejects(compileProject(legacy),/Legacy\.kt:.*nested @JsType.*bridge\.Handle.*bridge\.wrap/)
  assert.match(readFileSync(built.types,"utf8"),/expose\(\): import\("vue"\)\.Ref<number>/)
  assert.match(readFileSync(built.types,"utf8"),/fromField\(\): import\("vue"\)\.Ref<number>/)
})
