import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { strFromU8, unzipSync, zipSync } from "fflate"

const root = resolve(import.meta.dirname, "..")
const build = join(root, "build")
const seed = join(build, "compiler")
const frontend = join(root, "frontend/build/jsFrontend")
const target = join(build, "bootstrap-js")
const digest = bytes => createHash("sha256").update(bytes).digest("hex")
const sha = path => digest(readFileSync(path))
const list = dir => readdirSync(dir, {recursive:true, withFileTypes:true})
  .filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name).slice(dir.length+1)).sort()
const manifest = dir => Object.fromEntries(list(dir).map(file => [file,sha(join(dir,file))]))
const zip = files => zipSync(files, {mtime:new Date(2000,0,1), level:6})

function assemble(dir) {
  mkdirSync(dir, {recursive:true})
  for (const file of ["NOTICE", "LICENSE", "THIRD_PARTY_NOTICES.md", "README.md", "kmr-backend.mjs",
    "kjs-kmr-cli.mjs", "stdlib-headers.klib"]) cpSync(join(seed, file),join(dir,file))
  for (const file of ["kjs-kmr.mjs","rebuild.mjs"]) cpSync(join(import.meta.dirname,file),join(dir,file))
  cpSync(join(root,"src/commonMain/kotlin"), join(dir,"source"), {recursive:true})
  cpSync(join(frontend,"kmr"),join(dir,"kmr"),{recursive:true})
  cpSync(join(frontend,"headers"),join(dir,"headers"),{recursive:true})
  // None of the producers' serialized IR or compiled bodies enter the classpath.
  for (const file of list(join(frontend, "libraries"))) {
    const data = unzipSync(readFileSync(join(frontend,"libraries",file)), {
      filter: entry => entry.name === "default/manifest" || entry.name.endsWith(".knm")
    })
    assert.ok(data["default/manifest"], file)
    writeFileSync(join(dir,"headers",file),zip(data))
  }
  for (const name of list(join(dir,"headers"))) {
    const entries = Object.keys(unzipSync(readFileSync(join(dir,"headers",name))))
    assert.ok(entries.every(k => k.endsWith("/") || k === "default/manifest" || k.endsWith(".knm")), name)
  }
  assert.ok(list(dir).every(f => !/\.(wasm|jar|class)$/.test(f)))
}

function isolated(dir, entry, args=[]) {
  // Each generation has read-only access to its own files. It cannot read
  // the seed, the preceding compiler, or the output from any other stage.
  return execFileSync(process.execPath, ["--no-expose-wasm", "--experimental-permission",
    "--allow-fs-read=" + dir, join(dir,entry), ...args],
    { cwd:dir, env:{PATH:"/nonexistent"}, maxBuffer:32*1024*1024, timeout:180000 })
}
function rebuild(dir) { return isolated(dir, "rebuild.mjs") }

const work = mkdtempSync(join(build,"self-"))
try {
  const files = join(work,"inputs")
  assemble(files)
  const sourceRoot = join(files,"source")
  const sources = list(sourceRoot).filter(file => file.endsWith(".kt"))
  const libraries = list(join(files,"headers")).map(f => readFileSync(join(files,"headers",f)).toString("base64"))
  const {compileKotlin} = await import(pathToFileURL(join(seed, "kjs-kmr.mjs")))
  const report = {
    source:manifest(sourceRoot),
    frontend:manifest(join(files,"kmr")),
    metadata:manifest(join(files,"headers")),
    stages:[],
  }
  let code = Buffer.from(compileKotlin("kjs-kmr", sources,
    sources.map(f=>readFileSync(join(sourceRoot,f),"utf8")),libraries,false))
  const stage = n => join(work,"stage"+n)
  for (let n=1; n<=3; n++) {
    const dir = stage(n)
    cpSync(files,dir,{recursive:true})
    writeFileSync(join(dir,"backend.mjs"),code)
    const summary = {stage:n, bytes:code.length, sha256:digest(code)}
    console.log("Stage",n,summary.bytes,summary.sha256)
    report.stages.push(summary)
    if (n < 3) code = rebuild(dir)
  }
  assert.equal(report.stages[1].sha256,report.stages[2].sha256,"Stage 2 and 3 differ")
  assert.deepEqual(manifest(stage(2)),manifest(stage(3)), "The complete JS packages differ")
  assert.equal(report.stages[0].sha256,report.stages[1].sha256,"Seed and JS backends disagree")

  // A changed Kotlin emitter must change the next compiler's behavior.
  const changed = join(work,"changed")
  cpSync(stage(3),changed,{recursive:true})
  const numeric = join(changed,"source/dev/kjs/kmr/Numbers.kt")
  const original = readFileSync(numeric,"utf8")
  assert.equal(original.split("Math.imul(").length,2)
  writeFileSync(numeric,original.replace("Math.imul(","Math.imul(/* mutation */"))
  const mutated = rebuild(changed)
  assert.notEqual(digest(mutated),digest(code))
  writeFileSync(join(changed,"backend.mjs"),mutated)
  writeFileSync(numeric,original)
  assert.equal(digest(rebuild(changed)),digest(code),"Rebuilding the original input failed")
  for (const dir of [stage(3),changed]) {
    writeFileSync(join(dir,"Sample.kt"),"fun product(x:Int, y:Int) = x*y\nfun main() = println(product(6,7))")
    const js = isolated(dir,"kjs-kmr-cli.mjs",["Sample.kt","--main"]).toString()
    assert.equal(js.includes("/* mutation */"),dir===changed)
    writeFileSync(join(dir,"sample.mjs"), js)
    assert.equal(isolated(dir,"sample.mjs").toString(),"42\n")
    rmSync(join(dir,"Sample.kt"))
    rmSync(join(dir,"sample.mjs"))
  }
  report.mutation = {sha256:digest(mutated), checkedGeneratedCode:true}
  report.stable = true
  const packed = zip(Object.fromEntries(list(stage(3)).map(f=>[f,readFileSync(join(stage(3),f))])))
  const distribution = join(build,"distributions/kjs-kmr-js.zip")
  const replay = join(work,"replay")
  mkdirSync(replay)
  for (const [name, bytes] of Object.entries(unzipSync(packed))) {
    const file = join(replay,name)
    mkdirSync(resolve(file,".."), {recursive:true})
    writeFileSync(file,bytes)
  }
  assert.equal(digest(rebuild(replay)),digest(code),"Replaying the ZIP did not reproduce Stage 3")
  if (existsSync(target)) rmSync(target,{recursive:true})
  cpSync(stage(3),target,{recursive:true})
  writeFileSync(distribution,packed)
  report.archiveSha256 = digest(packed)
  writeFileSync(join(build,"bootstrap-js.json"),JSON.stringify(report,null,2)+"\n")
  console.log("Verified",sources.length,"KJS sources with a separately built KMR frontend:",distribution)
} finally {
  rmSync(work,{recursive:true,force:true})
}
