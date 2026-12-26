import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join, resolve} from "node:path"
import test from "node:test"
import {unzipSync} from "fflate"

const repo=resolve(import.meta.dirname,"..")
const sample=join(repo,"examples/native-store")

// Separate processes so neither the module loader nor the hot compiler
// can supply classes, inference state or exported declarations to the other.
test("stock K2 and the compatibility compiler agree on native-store",t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-stock-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for (const file of ["src","kotlin.json","run.mjs"]) cpSync(join(sample,file),join(root,file),{recursive:true})
  const config=join(root,"kotlin.json")
  writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config)),compilerOptions:{sourceMap:true}}))
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"store-check",type:"module",private:true}))
  const read=path=>readFileSync(join(root,"dist",path))
  function compile(stock) {
    const env={...process.env,KJS_STOCK_COMPILER:"0"}
    if (stock) env.JAVA_TOOL_OPTIONS=[env.JAVA_TOOL_OPTIONS,"-Xlog:class+load=info:file=kjs-load-%p.log:none"].filter(Boolean).join(" ")
    execFileSync(process.execPath,[join(repo,"bin/kjs.mjs"),"compile",".","--force",...(stock?["--stock"]:[])],{cwd:root,env,stdio:"pipe"})
    const result=execFileSync(process.execPath,["run.mjs"],{cwd:root,encoding:"utf8"})
    assert.deepEqual(JSON.parse(result),[{id:4,title:"KJS"}])
    const files=unzipSync(read("store.klib"))
    if (stock) for (const [name,contents] of Object.entries(files)) {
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
  assert.match(after.declarations,/readonly id: number/)
  assert.match(after.js,/isJsInstance\(/)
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
