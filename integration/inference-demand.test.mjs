import assert from "node:assert/strict"
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync} from "node:fs"
import {join} from "node:path"
import test from "node:test"
import {compileProject} from "../tool/compile.mjs"

test("a late declaration request can reach the worker while the CLI waits for K2", async t=>{
  const base=join(import.meta.dirname,"../.kjs")
  mkdirSync(base,{recursive:true})
  const root=mkdtempSync(join(base,"late-plan-"))
  const previous=process.env.KJS_INFERENCE_TRACE
  const trace=join(root,"trace.tsv")
  t.after(()=>{
    if (previous===undefined) delete process.env.KJS_INFERENCE_TRACE
    else process.env.KJS_INFERENCE_TRACE=previous
    rmSync(root,{recursive:true,force:true})
  })
  process.env.KJS_INFERENCE_TRACE=trace
  writeFileSync(join(root,"package.json"),'{"name":"late-plan","private":true}')
  writeFileSync(join(root,"kotlin.json"),'{"name":"app","platform":["kotlin","es"],"output":{"type":"check"}}')
  mkdirSync(join(root,"src"))
  // An alias bypasses the optional string literal hints. Only K2 can
  // establish that this is a genuine signature on the resolved target.
  writeFileSync(join(root,"src/App.kt"),`import dev.kjs.JsSignature as Contract
import dev.kjs.jsinfer
@Contract("<T>(value: T): T")
fun keep(value: dynamic): jsinfer = value
fun example(): String = keep("reader")
`)
  await compileProject(root)
  assert.match(readFileSync(trace,"utf8"),/resolve\tplan\tkeep\t/)
})
