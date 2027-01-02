import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { javaArgs, writeJavaArgFile } from "../lib/kotlin.js"

const jdk = tool => process.env.JAVA_HOME ? join(process.env.JAVA_HOME,"bin",tool) : tool
const java = jdk("java")

test("长命令行通过 JDK 参数文件原样传递路径和带引号的参数", t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs long args "))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,"Echo.java")
  writeFileSync(file,'class Echo { public static void main(String[] args) { System.out.print(String.join("|",args)); } }')
  const args=["", "a b", "C:\\dir with spaces\\", 'quote"here', "#hash", ...Array.from({length:450},(_,i)=>i+"x".repeat(80))]
  const command=javaArgs(root,[file,...args],java)
  if (process.platform==="win32") assert.deepEqual(command,["@"+join(root,"java.args")])
  assert.equal(execFileSync(java,command,{encoding:"utf8"}),args.join("|"))
})

test("长参数文件与直接启动 Java 使用相同的本地编码", t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs unicode args "))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,"Echo.java")
  writeFileSync(file,'class Echo { public static void main(String[] args) throws Exception { System.out.write(args[0].getBytes(java.nio.charset.StandardCharsets.UTF_8)); } }')
  const echo=args=>execFileSync(java,args,{encoding:"utf8"})
  // 不同 Windows 区域的启动器可表示的字符不同。GBK 中“乗”的末字节是反斜杠。
  const path=echo([file,"C:\\验证乗\\café\\тест\\Part.kt"])
  const command=javaArgs(root,[file,path,...Array(350).fill("x".repeat(100))],java)
  if (process.platform==="win32") assert.deepEqual(command,["@"+join(root,"java.args")])
  assert.equal(echo(command),path)
})

test("本机编码拒绝不可表示的字符和会变成路径分隔符的 MS932 日元符号", t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs charset "))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  // 在辅助 JVM 内切换代码页。通过 stdin 传入原始字符，避免命令行先替换它们。
  const probe=join(root,"Probe.java")
  writeFileSync(probe,[
    'class Probe { public static void main(String[] args) throws Exception {',
    '  System.setProperty("native.encoding", args[0]);',
    '  ArgEncoding.main(new String[0]);',
    '} }'
  ].join("\n"))
  execFileSync(jdk("javac"),["-d",root,resolve(import.meta.dirname,"../compiler/cli/ArgEncoding.java"),probe])
  const output=join(root,"out.bin")
  const encode=(charset,input)=>spawnSync(java,["-cp",root,"Probe",charset],{cwd:root,input:output+"\0"+input,encoding:"utf8"})
  const path="C:\\src\\a\\b.kt"
  const ok=encode("MS932",path)
  assert.equal(ok.status,0,ok.stderr)
  assert.equal(readFileSync(output,"ascii"),path)
  rmSync(output)
  for (const [charset,bad] of [["MS932","C:\\src\\a\u00a5b.kt"],["windows-1252","C:\\中文.kt"]]) {
    const result=encode(charset,path+"\0"+bad)
    assert.equal(result.status,1)
    assert.match(result.stderr,/cannot be represented losslessly/)
    assert.equal(existsSync(output),false)
  }
})

test("编码失败会清理临时文件并保留已有参数文件", t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs arg cleanup "))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const missing=join(root,"missing-java")
  const file=writeJavaArgFile(root,["-version"],missing)
  assert.throws(()=>writeJavaArgFile(root,["bad\0arg"],missing),/NUL/)
  assert.throws(()=>writeJavaArgFile(root,["bad\ud800arg"],missing),/Invalid Unicode/)
  assert.throws(()=>writeJavaArgFile(root,["路径"],missing),{code:"ENOENT"})
  assert.deepEqual(readdirSync(root),["java.args"])
  assert.equal(readFileSync(file,"ascii"),'"-version"\n')
})

function encoderProject(t) {
  const root=mkdtempSync(join(tmpdir(),"kjs encoder options "))
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:3}))
  // 工作目录用相对路径，包含本机代码页未必能表示的字符。只给子进程设置 JVM 选项。
  const work="参数 📁"
  mkdirSync(join(root,work))
  const script=`
    import {writeJavaArgFile} from ${JSON.stringify(new URL("../lib/kotlin.js",import.meta.url).href)}
    writeJavaArgFile(process.argv[1],["§",...Array(350).fill("x".repeat(100)),"end"],process.argv[2])
  `
  function encode(options) {
    const result=spawnSync(process.execPath,["--input-type=module","-e",script,work,java],{
      cwd:root,env:{...process.env,...options},windowsHide:true,encoding:"utf8"
    })
    assert.ifError(result.error)
    assert.equal(result.status,0,result.stderr)
    assert.deepEqual(readdirSync(join(root,work)),["java.args"])
    assert.ok(readFileSync(join(root,work,"java.args"),"latin1").endsWith('"end"\n'))
  }
  return {root,encode}
}

test("覆盖 user.dir 不会把编码结果写到私有工作目录之外", t=>{
  const {root,encode}=encoderProject(t)
  const other=join(root,"other dir")
  mkdirSync(other)
  encode({JAVA_TOOL_OPTIONS:'-Duser.dir="'+other+'"'})
  assert.deepEqual(readdirSync(other),[])
  assert.equal(existsSync(join(root,"encoded.bin")),false)
})

test("辅助 JVM 在调用方目录解析 JDK_JAVA_OPTIONS 的相对参数文件", t=>{
  const {root,encode}=encoderProject(t)
  writeFileSync(join(root,"vm.options"),"-Xlog:gc:file=encoder-gc.log\n")
  encode({JDK_JAVA_OPTIONS:"@vm.options"})
  assert.ok(existsSync(join(root,"encoder-gc.log")))
  assert.equal(existsSync(join(root,"encoded.bin")),false)
})

test("辅助 JVM 的 GC 日志不会写入参数文件，非 ASCII 参数能完整回显", t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs gc log "))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const file=join(root,"Echo.java")
  writeFileSync(file,[
    'class Echo { public static void main(String[] args) throws Exception {',
    '  System.out.write(String.join("|",args).getBytes(java.nio.charset.StandardCharsets.UTF_8));',
    '} }'
  ].join("\n"))
  const echo=args=>execFileSync(java,args,{encoding:"utf8"})
  const sample=echo([file,"验证乗 café тест 日本語 §"])
  assert.match(sample,/[^\x00-\x7f]/)
  const args=[sample,"","a b",'quote"here',"C:\\dir\\",...Array(360).fill("x".repeat(100))]
  const initial=process.env.JAVA_TOOL_OPTIONS
  let path
  try {
    process.env.JAVA_TOOL_OPTIONS=[initial,"-Xlog:gc"].filter(Boolean).join(" ")
    // 直接走参数文件写入路径，非 Windows CI 也会启动真实编码器。
    path=writeJavaArgFile(root,["--enable-native-access=ALL-UNNAMED",file,...args],java)
  } finally {
    if (initial===undefined) delete process.env.JAVA_TOOL_OPTIONS
    else process.env.JAVA_TOOL_OPTIONS=initial
  }
  assert.equal(readFileSync(path,"latin1").split("\n")[0],'"--enable-native-access=ALL-UNNAMED"')
  assert.equal(echo(["@"+path]),args.join("|"))
  assert.deepEqual(readdirSync(root).sort(),["Echo.java","java.args"])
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
