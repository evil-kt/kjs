import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

test("带空格的工程通过检查器跨进程查询 TS 类型，并生成可调用的分文件导出", async t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs paths "))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const trace=join(root,"trace.tsv")
  const cli=resolve(import.meta.dirname,"../bin/kjs.mjs")
  const env={...process.env,KJS_INFERENCE_MODE:"checker",KJS_INFERENCE_TRACE:trace}
  const compile=()=>execFileSync(process.execPath,[cli,"compile"],{cwd:root,env,encoding:"utf8",stdio:"pipe"})
  mkdirSync(join(root,"src"))
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"test-paths",type:"module"}))
  writeFileSync(join(root,"kotlin.json"),JSON.stringify({platform:"browser",runtime:"system"}))
  writeFileSync(join(root,"src/labels.ts"),'export function label(ok: boolean): string {return ok ? "yes" : "no"}')
  writeFileSync(join(root,"src/Probe.kt"),"package test.path\nimport local.labels.label\nfun show(ok: Boolean): String = label(ok)")
  const source=join(root,"src/main.ts")
  writeFileSync(source,'import {show} from "virtual:kotlin"; export const text:string = show(true)')
  compile()
  const out=join(root,".kjs/current")
  const entry=join(out,"app.mjs")
  assert.equal((await import(pathToFileURL(entry))).show(true),"yes")
  assert.match(readFileSync(trace,"utf8"),/\ttypescript\t/)
  const adapter=JSON.parse(readFileSync(join(out,"kt-modules.json")))["src/Probe.kt"]
  assert.ok(adapter && !adapter.includes("\\"))
  assert.ok(readFileSync(join(out,"app.d.mts"),"utf8").includes(adapter))
  assert.match(readFileSync(join(out,adapter.replace(/\.mjs$/,".d.mts")),"utf8"),/show\(ok: boolean\): string/)
  writeFileSync(source,'import {show} from "virtual:kotlin"; show("wrong")')
  assert.throws(compile,e=>/TS2345/.test(e.stderr))
})
