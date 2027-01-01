import { execFileSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { zipSync, strToU8 } from "fflate"
import { kmrClass, kmrFiles, kmrJar, kmrSourceStamp, kmrStamp, kmrVersion } from "../tool/kmr.mjs"
import { selectedKmrSources } from "./kmr-sources.mjs"

const root = resolve(import.meta.dirname,"..")
const sha = bytes=>createHash("sha256").update(bytes).digest("hex")
function save(path,bytes) {
  mkdirSync(dirname(path),{recursive:true})
  const tmp=path+"."+randomUUID()+".tmp"
  try { writeFileSync(tmp,bytes,{flag:"wx"}); renameSync(tmp,path) }
  finally { rmSync(tmp,{force:true}) }
}

async function compile(source) {
  const {provisionJvmCompiler}=await import("../lib/toolchain.js")
  const {java,compiler}=await provisionJvmCompiler()
  const work=mkdtempSync(join(tmpdir(),"kjs-kmr-"))
  try {
    // Compile precisely the bytes that were hashed. Relative names keep
    // checkout paths (including spaces and commas) out of -Xcommon-sources.
    for (const [path,bytes] of source.files) {
      mkdirSync(dirname(join(work,path)),{recursive:true})
      writeFileSync(join(work,path),bytes)
    }
    const cp=compiler.join(delimiter)
    execFileSync(java,["--enable-native-access=ALL-UNNAMED","-cp",cp,
      "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler","-no-stdlib","-no-reflect",
      "-jvm-target","17","-module-name","kjs-kmr","-classpath",cp,"-Xmulti-platform",
      "-Xcommon-sources="+source.common.join(","),"-d","classes",...source.common,...source.jvm],
      {cwd:work,stdio:"inherit"})

    const files = {[kmrStamp]:strToU8(kmrVersion),[kmrSourceStamp]:strToU8(source.sha256)}
    const classes=join(work,"classes")
    for (const path of readdirSync(classes,{recursive:true}).sort()) {
      const name=path.replaceAll("\\","/")
      if (!name.endsWith(".class")) continue
      if (!kmrClass.test(name)) throw Error("Unexpected KMR class "+name)
      files[name]=readFileSync(join(classes,path))
    }
    const jar=Buffer.from(zipSync(files,{mtime:new Date(2000,0,1)}))
    kmrFiles(jar,source.sha256)
    return jar
  } finally { rmSync(work,{recursive:true,force:true}) }
}

export async function prepareKmr() {
  const home=process.env.KMR_HOME
  const source=selectedKmrSources()
  const target=join(root,kmrJar)
  const stamp=join(root,".kjs/kmr-build.json")
  const key=createHash("sha256").update(source.sha256).update(kmrVersion)
  for (const file of [import.meta.filename,join(root,"scripts/kmr-sources.mjs"),join(root,"tool/kmr.mjs"),
    join(root,"toolchain.lock.json"),join(root,"lib/toolchain.js")]) key.update(readFileSync(file))
  const input=key.digest("hex")
  if (existsSync(target) && existsSync(stamp)) {
    try {
      const previous=JSON.parse(readFileSync(stamp,"utf8"))
      if (previous.input===input && previous.jar===sha(readFileSync(target))) return
    } catch { /* A stale or incomplete cache is rebuilt from source. */ }
  }
  const bytes=await compile(source)
  save(target,bytes)
  save(stamp,JSON.stringify({input,jar:sha(bytes)})+"\n")
  console.log("[kmr] compiled",source.common.length,"common and",source.jvm.length,
    "JVM sources from",home ? "KMR_HOME" : "the pinned snapshot",source.sha256.slice(0,12))
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await prepareKmr()
