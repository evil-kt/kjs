import { createHash, randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, delimiter, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { unzipSync, zipSync } from "fflate"
import { provision } from "../lib/toolchain.js"
import { kmrJar } from "../tool/kmr.mjs"

// The IDE provides the ABI. Only the implementation goes into npm's JVM
// bundle. Compile without any IntelliJ or FIR classes on the source classpath.
const root = resolve(import.meta.dirname,"..")
const api = ["TypeModel","BindingModel","LanguageApi"]
const engine = ["ArgumentChecks","GenericTypes","NamedTypes","TypeCalls","TypeOperations","TypeProjection","ValueKinds"]
const metadata = "META-INF/kjs-language.json"
export const languageJar = "lib/kjs-language.jar"
const entry = "dev/kjs/query/ProjectLanguage.class"
const valid = name => /^dev\/kjs\/query\/[\w$]+\.class$/.test(name)
const read = path => JSON.parse(readFileSync(path))
const digest = data => createHash("sha256").update(data).digest("hex")

export function verifyLanguage(bytes, pkg) {
  const contents = unzipSync(bytes)
  if (!contents[entry] || !contents[metadata] || Object.keys(contents).some(f=>f!==metadata && !valid(f)))
    throw Error("Invalid kjs language bundle contents")
  const info = JSON.parse(Buffer.from(contents[metadata]))
  if (info.version!==pkg.version || info.abi!==pkg.kjsIdea.language)
    throw Error("Language bundle does not match "+pkg.name+"@"+pkg.version)
  if (!info.classes || Object.keys(info.classes).length!==Object.keys(contents).length-1 ||
      Object.entries(info.classes).some(([name,hash])=>!valid(name) || !contents[name] || digest(contents[name])!==hash))
    throw Error("Incomplete kjs language bundle")
  return info
}

export async function buildLanguage(checkout=root) {
  const pkg = read(join(checkout,"package.json"))
  const target=join(checkout,languageJar)
  const model=join(checkout,kmrJar)
  const source=name=>join(checkout,"compiler/fir",name+".kt")
  const hash=createHash("sha256")
  for (const file of [import.meta.filename,model,join(checkout,"toolchain.lock.json"), ...[...api,...engine].map(source)])
    hash.update(readFileSync(file)).update("\0")
  const info={version:pkg.version,abi:pkg.kjsIdea.language,source:hash.digest("hex")}
  if (existsSync(target)) {
    try { if (verifyLanguage(readFileSync(target),pkg).source===info.source) return }
    catch { /* regenerate an incomplete or outdated local build */ }
  }
  const {java, compiler}=await provision({runtime:process.platform==="win32" ? "system" : "managed",projection:false,upstreamStdlib:true,platforms:[]})
  const stdlib=compiler.find(f=>/^kotlin-stdlib-\d/.test(basename(f)))
  if (!stdlib) throw Error("Missing Kotlin JVM standard library")
  const tmp = mkdtempSync(join(tmpdir(),"kjs-language-"))
  const contract=join(tmp,"api"), classes=join(tmp,"impl")
  const stage=target+"."+randomUUID()+".tmp"
  function compile(files,out,friend) {
    execFileSync(java,["--enable-native-access=ALL-UNNAMED","-cp",compiler.join(delimiter),
      "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler","-no-stdlib","-no-reflect","-jvm-target","17",
      "-classpath",[stdlib,model,friend].filter(Boolean).join(delimiter),
      ...(friend ? ["-Xfriend-paths="+friend] : []),"-d",out,...files.map(source)],{stdio:"inherit"})
  }
  try {
    compile(api,contract)
    compile(engine,classes,contract)
    const entries={}
    for(const file of readdirSync(classes,{recursive:true}).sort()) {
      const name=file.replaceAll("\\","/")
      if (!name.endsWith(".class")) continue
      if(!valid(name) || existsSync(join(contract,file))) throw Error("Unexpected language class "+file)
      entries[name]=readFileSync(join(classes,file))
    }
    const index=Object.fromEntries(Object.entries(entries).map(([name,data])=>[name,digest(data)]))
    entries[metadata]=Buffer.from(JSON.stringify({...info,classes:index}))
    const bytes=zipSync(entries,{mtime:new Date(2000,0,1)})
    verifyLanguage(bytes,pkg)
    mkdirSync(join(checkout,"lib"),{recursive:true})
    writeFileSync(stage,bytes)
    renameSync(stage,target)
    console.log("[kjs] JVM language",info.version,"ABI",info.abi,bytes.length,"bytes")
  } finally {
    rmSync(stage,{force:true})
    rmSync(tmp,{recursive:true,force:true})
  }
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) await buildLanguage()
