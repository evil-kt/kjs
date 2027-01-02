import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { javaArgs } from "../lib/kotlin.js"

test("长命令行通过 JDK 参数文件原样传递路径和带引号的参数", t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs long args "))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,"Echo.java")
  writeFileSync(file,'class Echo { public static void main(String[] args) { System.out.print(String.join("|",args)); } }')
  const args=["", "a b", "C:\\dir with spaces\\", 'quote"here', "#hash", ...Array.from({length:450},(_,i)=>i+"x".repeat(80))]
  const command=javaArgs(root,[file,...args])
  if (process.platform==="win32") assert.deepEqual(command,["@"+join(root,"java.args")])
  const java=process.env.JAVA_HOME ? join(process.env.JAVA_HOME,"bin/java") : "java"
  assert.equal(execFileSync(java,command,{encoding:"utf8"}),args.join("|"))
})

test("长参数文件与直接启动 Java 使用相同的本地编码", t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs unicode args "))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,"Echo.java")
  writeFileSync(file,'class Echo { public static void main(String[] args) throws Exception { System.out.write(args[0].getBytes(java.nio.charset.StandardCharsets.UTF_8)); } }')
  const java=process.env.JAVA_HOME ? join(process.env.JAVA_HOME,"bin/java") : "java"
  const echo=args=>execFileSync(java,args,{encoding:"utf8"})
  // 不同 Windows 区域的启动器可表示的字符不同。GBK 中“乗”的末字节是反斜杠。
  const path=echo([file,"C:\\验证乗\\café\\тест\\Part.kt"])
  const command=javaArgs(root,[file,path,...Array(350).fill("x".repeat(100))],java)
  if (process.platform==="win32") assert.deepEqual(command,["@"+join(root,"java.args")])
  assert.equal(echo(command),path)
})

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
