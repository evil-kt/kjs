import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { provision } from "../../lib/toolchain.js"
import { npmCli } from "../../lib/runtime-packages.js"

const root = import.meta.dirname
const json = file => JSON.parse(readFileSync(join(root,file)))
export async function packCoroutines(dest = resolve(root,"../../release")) {
  const pkg = json("package.json")
  const work = mkdtempSync(join(tmpdir(),"kjs-coroutines-"))
  const stage = join(work,"package")
  try {
    await buildCoroutines(stage,pkg)
    mkdirSync(dest,{recursive:true})
    const args = ["pack","--json","--ignore-scripts","--pack-destination",dest]
    const npm = npmCli()
    const stdout = execFileSync(npm ? process.execPath : "npm",npm ? [npm,...args] : args,{cwd:stage,encoding:"utf8"})
    return join(dest,JSON.parse(stdout)[0].filename)
  } finally {
    rmSync(work,{recursive:true,force:true})
  }
}
export async function buildCoroutines(stage,pkg=json("package.json")) {
    const out = join(stage,"klib")
    const {coroutineLibs} = await provision({ kotlin:pkg.kjs.kotlin, runtime:process.platform==="win32" ? "system" : "managed", coroutines:true })
    const integrity = pkg.kjs.integrity = {}
    mkdirSync(out,{recursive:true})
    for (const {path,sha256} of coroutineLibs) {
      cpSync(path,join(out,basename(path)))
      integrity["klib/"+basename(path)] = sha256
    }
    for (const file of ["README.md","NOTICE"]) cpSync(join(root,file),join(stage,file))
    cpSync(resolve(root,"../../LICENSE"),join(stage,"LICENSE"))
    writeFileSync(join(stage,"package.json"),JSON.stringify(pkg,null,2)+"\n")
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) console.log(await packCoroutines())
