import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { unzipSync, zipSync } from "fflate"
import { inputs } from "./inputs.mjs"

const root = resolve(import.meta.dirname,"../..")
const build = join(root,"build")
const seed = join(build,"compiler")
const frontend = join(root,"frontend/build")
const digest = data => createHash("sha256").update(data).digest("hex")
const list = dir => readdirSync(dir,{recursive:true,withFileTypes:true}).filter(f=>f.isFile())
  .map(f=>join(f.parentPath,f.name).slice(dir.length+1)).sort()
const manifest = dir => Object.fromEntries(list(dir).map(f=>[f,digest(readFileSync(join(dir,f)))]))
const zip = files => zipSync(files,{mtime:new Date(2000,0,1),level:6})
const pack = dir => zip(Object.fromEntries(list(dir).map(f=>[f,readFileSync(join(dir,f))])))

function assemble(dir) {
  const source = join(dir,"source")
  mkdirSync(dir,{recursive:true})
  for (const file of ["NOTICE","README.md","LICENSE","THIRD_PARTY_NOTICES.md","stdlib-headers.klib",
    "kmr-backend.mjs","kjs-kmr-cli.mjs"]) cpSync(join(seed,file),join(dir,file))
  for (const file of ["inputs.mjs","kjs-kmr.mjs","rebuild.mjs","dump-ir.mjs"]) {
    cpSync(join(import.meta.dirname,file),join(dir,file))
  }
  cpSync(join(root,"bootstrap/dump-raw-fir.mjs"),join(dir,"dump-raw-fir.mjs"))
  const cli = join(dir,"dump-raw-fir.mjs")
  writeFileSync(cli,readFileSync(cli,"utf8").replace("./parser.mjs","./compiler.mjs"))
  // The only precompiled runtime is the third party syntax-api dependency
  // and its adapter. This project has no dependency on the frontend project.
  cpSync(join(root,"syntax-runtime/build/runtime"),join(dir,"syntax"),{recursive:true})
  cpSync(join(frontend,"sources/commonMain"),source,{recursive:true})
  const kmr = list(source).filter(f=>f.endsWith(".kt"))
  cpSync(join(root,"src/commonMain/kotlin"),source,{recursive:true,errorOnExist:true,force:false})
  const backend = list(source).filter(f=>f.endsWith(".kt")&&!kmr.includes(f))
  for (const path of ["dev/evilkt/kmr/resolve/Builtins.seed.kt","dev/evilkt/kmr/syntax/Parser.seed.kt"]) {
    // When built as a single module, bind directly to the Kotlin declaration
    // generator and parser included in this same source tree.
    const text=readFileSync(join(root,"frontend/src/seedMain/kotlin",path),"utf8")
    assert.ok(text.includes("internal actual fun "))
    writeFileSync(join(source,path),text.replace("internal actual fun ","internal fun "))
  }
  const api=join(source,"dev/kjs/kmr/bootstrap")
  mkdirSync(api,{recursive:true})
  cpSync(join(import.meta.dirname,"Compiler.kt"),join(api,"Compiler.kt"))
  const headers = join(dir,"headers")
  mkdirSync(headers)
  for (const file of list(join(frontend,"jsDependencies")).filter(f=>f.endsWith(".klib"))) {
    const data=unzipSync(readFileSync(join(frontend,"jsDependencies",file)),{
      filter: e=>e.name==="default/manifest" || e.name.endsWith(".knm")
    })
    assert.ok(data["default/manifest"])
    assert.ok(!Object.keys(data).some(f=>f.includes("package_dev.evilkt.kmr")||f.includes("package_dev.kjs")))
    writeFileSync(join(headers,file),zip(data))
  }
  assert.ok(kmr.includes("dev/evilkt/kmr/ir/Module.kt") && kmr.includes("dev/evilkt/kmr/resolve/Engine.kt"))
  assert.ok(backend.includes("dev/kjs/kmr/Backend.kt"))
  assert.ok(!list(dir).some(f=>/\.(wasm|jar|class)$|kmr-frontend/.test(f)))
  return {kmr:kmr.length,backend:backend.length,source:manifest(source),headers:manifest(headers),
    dependencies:manifest(join(dir,"syntax")),stages:[]}
}

function isolated(dir,command,...args) {
  return execFileSync(process.execPath,["--max-old-space-size=6144","--no-expose-wasm","--experimental-permission",
    "--allow-fs-read="+dir,join(dir,command),...args],
    {cwd:dir, env:{PATH:"/nonexistent"},stdio:["ignore","pipe","pipe"],maxBuffer:128*1024*1024,timeout:1800000})
}

function extract(bytes,dir) {
  for (const [name,data] of Object.entries(unzipSync(bytes))) {
    const file=join(dir,name)
    mkdirSync(resolve(file,".."),{recursive:true})
    writeFileSync(file,data)
  }
}

const work=mkdtempSync(join(build,"whole-"))
try {
  const dir = i=>join(work,"stage"+i)
  const report=assemble(dir(1))
  const {paths,sources,libs}=inputs(dir(1))
  console.log("Whole compiler inputs",paths.length,"Kotlin files and",libs.length,"external KLIB headers")
  const {compileKotlin}=await import(pathToFileURL(join(seed,"kjs-kmr.mjs")))
  let code=Buffer.from(compileKotlin("kmr-compiler",paths,[...sources.values()],
    libs.map(b=>Buffer.from(b).toString("base64")),false))
  let packed
  for(let i=1;i<=3;i++) {
    const stage=dir(i)
    const imports=code.toString().split("\n").filter(line=>line.startsWith("import "))
    assert.ok(imports.length===1 && imports[0].endsWith('from "./syntax/api.mjs";'),"Unexpected compiler dependencies: "+imports.join(", "))
    writeFileSync(join(stage,"compiler.mjs"),code)
    const entry={stage:i,sha256:digest(code),bytes:code.length}
    console.log("Stage",i,entry.bytes,entry.sha256)
    report.stages.push(entry)
    if (i===3) break
    if (i===1) cpSync(stage,dir(2),{recursive:true})
    else {
      // Stage 3 runs entirely from a fresh extraction of the candidate ZIP.
      packed=pack(stage)
      extract(packed,dir(3))
    }
    code=isolated(i===1?stage:dir(3),"rebuild.mjs")
  }
  assert.deepEqual(manifest(dir(2)),manifest(dir(3)),"Stage 2 and 3 differ")
  assert.ok(readFileSync(join(dir(2),"compiler.mjs")).equals(code),"Rebuilt executable differs from ZIP")
  assert.equal(report.stages[0].sha256,report.stages[1].sha256,"Seed and generated compiler disagree")
  const replay=dir(3)
  writeFileSync(join(replay,"Main.kt"),"fun main() = println(6*7)\n")
  const js=isolated(replay,"kjs-kmr-cli.mjs","Main.kt","--main")
  writeFileSync(join(replay,"program.mjs"),js)
  assert.equal(isolated(replay,"program.mjs").toString(),"42\n")
  assert.match(isolated(replay,"dump-ir.mjs","Main.kt").toString(),/FUN name:main/)
  assert.match(isolated(replay,"dump-raw-fir.mjs","Main.kt").toString(),/FirNamedFunctionImpl.*main.*phase=RAW_FIR/)
  // An additional source file must become an executable export. Only this
  // temporary extraction is changed, after comparison with the shipped ZIP.
  const probe = join(replay,"source/dev/kjs/kmr/bootstrap/ChangeProbe.kt")
  writeFileSync(probe,"package dev.kjs.kmr.bootstrap\nfun addedDuringRebuild(x: Int) = x * 7\n")
  const modified = isolated(replay,"rebuild.mjs")
  assert.notEqual(digest(modified),digest(code))
  writeFileSync(join(replay,"modified.mjs"),modified)
  writeFileSync(join(replay,"check.mjs"),
    'import { addedDuringRebuild } from "./modified.mjs"\nconsole.log(addedDuringRebuild(6))\n')
  assert.equal(isolated(replay,"check.mjs").toString(),"42\n")
  report.mutation={sha256:digest(modified),observed:42}
  const target=join(build,"full")
  if (existsSync(target)) rmSync(target,{recursive:true})
  cpSync(dir(2),target,{recursive:true})
  const distribution=join(build,"distributions/kjs-kmr-full.zip")
  writeFileSync(distribution,packed)
  report.archiveSha256=digest(packed)
  report.stable=true
  writeFileSync(join(build,"bootstrap-full.json"),JSON.stringify(report,null,2)+"\n")
  console.log("Rebuilt from Kotlin source with no precompiled KMR modules:",distribution)
} finally {
  rmSync(work,{recursive:true,force:true})
}
