import assert from "node:assert/strict"
import {execFileSync,spawnSync} from "node:child_process"
import {createHash} from "node:crypto"
import {cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join, resolve} from "node:path"
import test from "node:test"
import {unzipSync} from "fflate"
import {consumer} from "./preview/consumer.mjs"

const repo=resolve(import.meta.dirname,"..")
const sample=join(repo,"examples/native-store")

// Separate processes so neither the module loader nor the hot compiler
// can supply classes, inference state or exported declarations to the other.
// Captured from the last compatibility frontend at c74de36 using the
// store-check package below. No compiler overlays are shipped or loaded.
const hashes={
  js:"b9987f3eac40ce41a7247020c1fd81a5aa78b3f5e18f201496561630a9c2f0de",
  declarations:"28318003f8581ba9a5f7addcf45aac0a2b76128414952e91ac8352f46580f8b8",
  mappings:"5a2d2f04ac4340a4bc0192a5dccf15104ae797a96de0ee818924f51b6062e58b",
  index:"06022b8d26f067a9d21f5b34301cfc02acd0a6048ac2c28725b8cb4a3dfac3e7"
}

test("native-store uses the original compiler by default and preserves the published surface",t=>{
  const installed=process.env.KJS_TEST_CLI_ARCHIVE && consumer(t)
  const root=installed?.root ?? mkdtempSync(join(tmpdir(),"kjs-stock-"))
  if (!installed) t.after(()=>rmSync(root,{recursive:true,force:true}))
  const cli=installed?.path("node_modules/@evil-kt/kjs/bin/kjs.mjs") ?? join(repo,"bin/kjs.mjs")
  for (const file of ["src","kotlin.json","run.mjs"]) cpSync(join(sample,file),join(root,file),{recursive:true})
  const config=join(root,"kotlin.json")
  writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config)),compilerOptions:{sourceMap:true}}))
  const pkg=installed ? JSON.parse(installed.read("package.json")) : {type:"module",private:true}
  writeFileSync(join(root,"package.json"),JSON.stringify({...pkg,name:"store-check"}))
  if (installed) installed.install(true)
  assert.match(execFileSync(process.execPath,[cli,"--help"],{cwd:root,encoding:"utf8"}),/--stock.*original Kotlin compiler/)
  const read=path=>readFileSync(join(root,"dist",path))
  function compile(alias) {
    const env={...process.env,NODE_PATH:""}
    if (alias) env.KJS_STOCK_COMPILER="0"
    env.JAVA_TOOL_OPTIONS=[env.JAVA_TOOL_OPTIONS,"-Xlog:class+load=info:file=kjs-load-%p.log:none"].filter(Boolean).join(" ")
    execFileSync(process.execPath,[cli,"compile",".","--force",...(alias?["--stock"]:[])],{cwd:root,env,stdio:"pipe"})
    const result=execFileSync(process.execPath,["run.mjs"],{cwd:root,encoding:"utf8"})
    assert.deepEqual(JSON.parse(result),[{id:4,title:"KJS"}])
    const files=unzipSync(read("store.klib"))
    for (const [name,contents] of Object.entries(files)) {
      assert.doesNotMatch(name,/dev\.kjs\.editor|__GENERATED__/)
      assert.ok(!Buffer.from(contents).includes("editor"),"FIR carrier leaked into "+name)
    }
    const map=JSON.parse(read("kotlin_store/shelf/Main.mjs.map"))
    assert.ok(map.sources.some(path=>path.endsWith("Main.kt")) && map.mappings.length>0)
    return {
      map,
      js:read("kotlin_store/shelf/Main.mjs").toString(),
      declarations:read("kotlin_store/shelf/Main.export.d.mts").toString(),
      index:JSON.parse(Buffer.from(files["default/resources/kjs/projections.json"]).toString())
    }
  }
  const before=compile(false)
  const after=compile(true)
  assert.deepEqual(after,before)
  for (const [key,content] of Object.entries({js:before.js,declarations:before.declarations,mappings:before.map.mappings,index:JSON.stringify(before.index)}))
    assert.equal(createHash("sha256").update(content).digest("hex"),hashes[key],key)
  assert.match(after.declarations,/readonly id: number/)
  assert.match(after.js,/isJsInstance\(/)
  const main=join(root,"src/Main.kt")
  writeFileSync(main,readFileSync(main,"utf8").replace('typed.get("title")','typed.get("email")'))
  const broken=spawnSync(process.execPath,[cli,"check",".","--force"],{cwd:root,encoding:"utf8",env:{...process.env,NODE_PATH:""}})
  assert.equal(broken.status,1)
  assert.match(broken.stderr,/Main\.kt:45:35: error: TS2345.*email/)
  const loads=readdirSync(root).filter(f=>/^kjs-load-\d+\.log$/.test(f))
    .map(f=>readFileSync(join(root,f),"utf8")).join("\n")
  assert.match(loads,/dev\.kjs\.query\.StandaloneKt source:/)
  assert.match(loads,/dev\.kjs\.backend\.JsEntryKt source:/)
  for (const name of ["fir.resolve.ScopeUtilsKt","types.TypeCheckerState","library.impl.KlibMetadataComponentWriterImpl",
    "ir.backend.js.lower.coroutines.ReplaceExportedSuspendFunctionsCallsWithTheirBridgeCall",
    "ir.backend.js.utils.AnnotationUtilsKt",
    "ir.backend.js.transformers.irToJs.IrElementToJsExpressionTransformer"]) {
    const source=loads.split("\n").find(line=>line.startsWith("org.jetbrains.kotlin."+name+" source:"))
    assert.match(source ?? "",/kotlin-compiler-embeddable-2\.5\.0\.jar$/,name)
  }
  assert.doesNotMatch(loads,/dev\.kjs\.(?:compiler\.OverlayKt|backend\.ObjectLiteralsKt)|source: .*\/(?:overlay|js-backend-[\da-f]+)\//)
})
