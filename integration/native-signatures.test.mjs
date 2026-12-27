import assert from "node:assert/strict"
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {dirname, join} from "node:path"
import {fileURLToPath, pathToFileURL} from "node:url"
import test from "node:test"
import {isRef,watch} from "vue"
import {nativeContractFixture,nativeProbe} from "../scripts/native-contract-fixture.mjs"
import ts from "typescript"
import {compileProject} from "../tool/compile.mjs"

test("native signatures keep Kotlin delegates and reuse the existing reference through a binary library", {timeout:200000}, async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),"kjs-native-contract-")))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const lib=await nativeContractFixture(dir)
  const incoming=readFileSync(lib)
  const put=(path,text)=>{
    const file=join(dir,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof text==="string"?text:JSON.stringify(text))
    return file
  }
  const app=join(dir,"app")
  put("app/package.json",{name:"use-bridge",type:"module",dependencies:{bridge:"1.0.0",vue:"*"}})
  put("app/kotlin.json",{name:"probe",platform:["kotlin","es"],
      compilerOptions:{freeCompilerArgs:["-Xir-per-module"]},output:{type:"library",dir:"dist"}})
  put("app/node_modules/bridge/package.json",{name:"bridge",version:"1.0.0",kjs:{format:1,libraries:["./klib"]}})
  const libs=join(app,"node_modules/bridge/klib")
  mkdirSync(libs)
  copyFileSync(lib,join(libs,"bridge.klib"))
  for (const pkg of ["vue","@vue"])
    symlinkSync(fileURLToPath(new URL("../node_modules/"+pkg,import.meta.url)),join(app,"node_modules",pkg),"junction")
  put("app/src/Probe.kt",nativeProbe)
  const built=await compileProject(app)
  const mod=await import(pathToFileURL(built.js))
  assert.equal(mod.once(),1)
  assert.equal(mod.fromProxy(),1)
  assert.equal(mod.genericViews(),3)
  assert.equal(mod.directNested(),1)
  const first=mod.identity()
  assert.ok(isRef(first))
  assert.equal(first.value,2)
  const updates=[]
  const stop=watch(first,x=>updates.push(x),{flush:"sync"})
  mod.write(first)
  assert.equal(mod.updateProxy(first),8)
  stop()
  assert.deepEqual(updates,[3,8])
  assert.equal(mod.nested().value,1)
  const dts=readFileSync(built.types,"utf8")
  assert.match(dts,/nested\(\): import\("vue"\)\.Ref<number>/)
  const consumer=put("app/use.mts",`import {nested, write} from "./dist/${built.js.split(/[\\/]/).pop()}"
const x = nested()
const n: number = x.value
write(x)
// @ts-expect-error native Ref has only one value layer
x.value.value
`)
  const program=ts.createProgram([consumer],{strict:true,noEmit:true,types:[],module:ts.ModuleKind.NodeNext,target:ts.ScriptTarget.ES2022})
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d=>ts.flattenDiagnosticMessageText(d.messageText," ")),[])
  assert.deepEqual(readFileSync(lib),incoming)
  put("app/src/Invalid.kt",`import bridge.Handle
fun wrong(): Handle<Int> = nested().value
fun twice(): Int = nested().value.value
fun invalidDeep(): Int = bridge.deep(State(create())).count.value
fun invalidWrite() { bridge.deep(State(create())).count = 7 }
`)
  await assert.rejects(compileProject(app),err=>{
    assert.match(err.message,/Invalid.kt:2:.*(?:mismatch|expected).*Int/)
    assert.match(err.message,/Invalid.kt:3:.*unresolved reference 'value'/i)
    assert.match(err.message,/Invalid.kt:4:.*unresolved reference 'value'/i)
    assert.match(err.message,/Invalid.kt:5:.*(?:reassigned|readonly|immutable)/i)
    return true
  })
})
