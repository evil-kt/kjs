import { execFileSync } from "node:child_process"
import { createHash,randomUUID } from "node:crypto"
import { cpSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync } from "node:fs"
import { join,resolve } from "node:path"
import { tmpdir } from "node:os"
import { unzipSync } from "fflate"
import { buildCoroutines } from "../packages/coroutines/pack.mjs"
import { stdlibBuild } from "../packages/stdlib/pack.mjs"
import { cacheRoot,runtimeVersions } from "../lib/toolchain.js"
import { npmCli, runtimePackage } from "../lib/runtime-packages.js"
import { buildLanguage } from "./language-runtime.mjs"
import { prepareKmr } from "./prepare-kmr.mjs"

const root=resolve(import.meta.dirname,"..")
const cli=JSON.parse(readFileSync(join(root,"package.json")))
const hash=(path,algo="sha256")=>createHash(algo).update(readFileSync(path)).digest("hex")
const save=(path,value)=>{
  const temp=path+"."+randomUUID()
  try {writeFileSync(temp,value);renameSync(temp,path)}
  finally {rmSync(temp,{force:true})}
}

export async function packRuntimes({only,dest}={}) {
  if (!only) {
    await prepareKmr()
    await buildLanguage()
  }
  if (only && !Object.hasOwn(runtimeVersions,only)) throw Error("Unknown runtime "+only)
  const work=mkdtempSync(join(tmpdir(),"kjs-runtime-release-"))
  const lock={}
  if (dest) mkdirSync(dest,{recursive:true})
  try {
    for (const [kind,version] of Object.entries(runtimeVersions)) {
      if (only && only!==kind) continue
      const stage=join(work,kind)
      if (kind==="stdlib") cpSync(await stdlibBuild(),stage,{recursive:true})
      else await buildCoroutines(stage)
      const path=join(stage,"package.json")
      const {private:_private,...pkg}=JSON.parse(readFileSync(path))
      const name="@evil-kt/"+kind
      if (pkg.name!==name || pkg.scripts || pkg.dependencies) throw Error("Unexpected runtime package "+name)
      Object.assign(pkg,{version,repository:{...cli.repository,directory:"packages/"+kind},publishConfig:cli.publishConfig})
      writeFileSync(path,JSON.stringify(pkg,null,2)+"\n")
      const npm=npmCli()
      const args=["pack","--json","--ignore-scripts","--pack-destination",work]
      const [result]=JSON.parse(execFileSync(npm ? process.execPath : "npm",npm ? [npm,...args] : args,
        {cwd:stage,encoding:"utf8"}))
      const files={}
      for (const {path:file} of result.files) {
        if (!/^(?:package\.json|NOTICE|LICENSE|README\.md|(?:dist|klib)\/[\w.-]+\.(?:klib|mjs|d\.mts))$/.test(file))
          throw Error("Unexpected runtime file "+file)
        const src=join(stage,file)
        if (file.endsWith(".klib")) {
          const tables=unzipSync(readFileSync(src),{filter:entry=>entry.name.endsWith("/strings.knt")})
          for (const data of Object.values(tables)) {
            if (/kotlin-js[/\\][^/\\]+[/\\]stage-[\w-]+[/\\]|\/Users\/|\/private\/var\/folders\//.test(Buffer.from(data).toString("latin1")))
              throw Error("Absolute build path in "+file+". Rebuild using a fresh KJS_CACHE.")
          }
        }
        files[file]=hash(src)
      }
      const archive=join(work,result.filename)
      const spec=lock[kind]={name,version,sha512:hash(archive,"sha512"),files}
      // Local source builds can exercise an unpublished CLI fully offline.
      await runtimePackage(cacheRoot,root,spec,archive)
      if (!dest) continue
      const out=join(dest,result.filename)
      save(out,readFileSync(archive))
      save(out+".sha256",hash(archive)+"  "+result.filename+"\n")
      console.log("[release]",result.filename,result.size,"bytes")
    }
    if (!only) save(join(root,"lib/runtime.lock.json"),JSON.stringify(lock,null,2)+"\n")
    return lock
  } finally {rmSync(work,{recursive:true,force:true})}
}
if (process.argv[1] && resolve(process.argv[1])===import.meta.filename) {
  const only=process.argv[2]
  await packRuntimes({only,dest:only ? join(root,"release") : undefined})
}
