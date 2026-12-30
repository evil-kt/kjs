// The Gradle executable belongs only to this optional KMP producer.
// Neither consumer sees a Gradle project or source files from the library.
import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {createHash} from "node:crypto"
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join, delimiter, resolve} from "node:path"
import {parseArgs} from "node:util"
import {compileProject} from "../tool/compile.mjs"
import {projectAt} from "../tool/project.mjs"
import {inspectLibrary,libraryRuntime} from "../lib/packages.js"
import {provision} from "../lib/toolchain.js"

const {values}=parseArgs({options:{gradle:{type:"string",default:"gradle"},offline:{type:"boolean"}}})
if (values.offline) process.env.KJS_OFFLINE="1"
const version="2.5.0"
const fixture=resolve(import.meta.dirname,"../integration/dual-stack")
const workspace=realpathSync(mkdtempSync(join(tmpdir(),"kjs-compat-")))
const out=resolve(import.meta.dirname,"../.kjs/dual-stack")
const digest=path=>createHash("sha256").update(readFileSync(path)).digest("hex")
const json=(file,data)=>writeFileSync(file,JSON.stringify(data,null,2)+"\n")
function project(name,source,config) {
  const root=join(workspace,name)
  mkdirSync(join(root,"src"),{recursive:true})
  copyFileSync(join(fixture,source),join(root,"src",source))
  json(join(root,"package.json"),{name,private:true,type:"module"})
  json(join(root,"kotlin.json"),{name:"sample",compilerOptions:{version},platform:["kotlin","es"],...config})
  return root
}

async function produce() {
  const dir=join(workspace,"kmp")
  mkdirSync(join(dir,"src/commonMain/kotlin"),{recursive:true})
  copyFileSync(join(fixture,"Library.kt"),join(dir,"src/commonMain/kotlin/Library.kt"))
  writeFileSync(join(dir,"settings.gradle.kts"),'rootProject.name="sharedFixture"\n')
  writeFileSync(join(dir,"build.gradle.kts"),`plugins { kotlin("multiplatform") version "${version}" }
repositories { mavenCentral() }
kotlin { jvm(); js { nodejs() } }
`)
  execFileSync(values.gradle,["--no-daemon","--max-workers=2","--console=plain",...(values.offline?["--offline"]:[]),"jsJar"],
    {cwd:dir,stdio:"inherit"})
  const libs=join(dir,"build/libs")
  const jars=readdirSync(libs).filter(n=>n.endsWith(".klib"))
  assert.equal(jars.length,1)
  const kjs=project("kjs","Library.kt",{name:"sharedFixture",output:{type:"klib"}})
  const plain=project("plain","Library.kt",{name:"sharedFixture",compilerPlugins:[],output:{type:"klib"}})
  const result=await compileProject(kjs)
  const vanilla=await compileProject(plain)
  const tools=await provision(projectAt(kjs).tools)
  const runtime=tools.libraries.find(file=>inspectLibrary(file).module==="dev.kjs.runtime")
  assert.ok(runtime && libraryRuntime(result.klib).usesRuntime)
  assert.equal(libraryRuntime(vanilla.klib).usesRuntime,false)
  return {kmp:join(libs,jars[0]),plain:vanilla.klib,kjs:result.klib,runtime}
}

async function consume(producer,consumer,artifact,hash,stock,helper=false) {
  const root=project(producer+"-"+consumer+(helper?"-with-runtime":""),"Use.kt",{localKlibs:["./library.klib"]})
  const library=join(root,"library.klib")
  copyFileSync(artifact,library)
  assert.equal(digest(library),hash)
  let entry
  if (consumer==="kjs") entry=(await compileProject(root)).js
  else {
    const libraries=[stock.stdlib,library]
    if (helper) {
      const runtime=join(root,"dev.kjs.runtime.klib")
      copyFileSync(join(out,"runtime.klib"),runtime)
      assert.equal(digest(runtime),report.artifacts.runtime)
      libraries.push(runtime)
    }
    const cli=(...args)=>execFileSync(stock.java,["--enable-native-access=ALL-UNNAMED",
      "-cp",stock.compiler.join(delimiter),"org.jetbrains.kotlin.cli.js.K2JSCompiler",
      "-module-kind","es","-target","es2015","-ir-output-name","sample",
      "-libraries",libraries.join(delimiter),...args],{cwd:root,stdio:"inherit"})
    cli("-ir-output-dir","klib","src/Use.kt")
    cli("-Xir-produce-js","-Xinclude=klib/sample.klib","-ir-output-dir","dist","-main","noCall")
    entry=join(root,"dist/sample.mjs")
  }
  const actual=execFileSync(process.execPath,["--input-type=module","-e",
    'import {pathToFileURL} from "node:url";console.log((await import(pathToFileURL(process.argv[1]))).verify())',entry],
    {cwd:root,encoding:"utf8",stdio:"pipe"}).trim()
  assert.equal(actual,"A:Book/Album/Third/42/Book/1")
  assert.equal(digest(library),hash)
  return actual
}

const report={kotlin:version,artifacts:{},results:[]}
try {
  mkdirSync(out,{recursive:true})
  const producers=await produce()
  const stock=await provision({kotlin:version,projection:false,upstreamStdlib:true,platforms:["kotlin"]})
  for (const [name,artifact] of Object.entries(producers)) {
    const copy=join(out,name+".klib")
    copyFileSync(artifact,copy)
    report.artifacts[name]=digest(copy)
  }
  for (const name of ["kmp","plain","kjs"]) rmSync(join(workspace,name),{recursive:true,force:true})
  for (const producer of ["kmp","plain","kjs"]) for (const consumer of ["stock","kjs"]) {
    const result={producer,consumer}
    try {
      const run=helper=>consume(producer,consumer,join(out,producer+".klib"),report.artifacts[producer],stock,helper)
      try { result.output=await run(false) }
      catch(error) {
        if (producer!=="kjs" || consumer!=="stock" || !/IrLinkageError:.*dev\.kjs\/finishJsProperties/.test(error.stderr??"")) throw error
        result.bareRuntimeError="IrLinkageError: dev.kjs/finishJsProperties"
        result.requires="dev.kjs.runtime"
        result.output=await run(true)
      }
      console.log("[compat]",producer,"→",consumer,result.requires??"direct",result.output)
    } catch (error) {
      process.exitCode=1
      result.error=error.status ? "compiler or runtime exited "+error.status :
        error.message.split("\n")[0].replaceAll(workspace,"<work>")
      console.error("[compat]",producer,"→",consumer,error.stderr??result.error)
    }
    report.results.push(result)
  }
} finally {
  json(join(out,"result.json"),report)
  rmSync(workspace,{recursive:true,force:true})
}
