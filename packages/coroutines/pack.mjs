import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { mavenArtifact, provision } from "../../lib/toolchain.js"
import { compileKotlin } from "../../lib/kotlin.js"
import { inspectLibrary } from "../../lib/packages.js"

const root = import.meta.dirname
const json = file => JSON.parse(readFileSync(join(root,file)))
export async function packCoroutines(dest = resolve(root,"../../release")) {
  const pkg = json("package.json")
  const work = mkdtempSync(join(tmpdir(),"kjs-coroutines-"))
  const stage = join(work,"package")
  const out = join(stage,"klib")
  try {
    const tools = await provision({ kotlin:pkg.kjs.kotlin, runtime:"managed",
      compilerOptions:{freeCompilerArgs:["-Xklib-relative-path-base="+realpathSync(root)]} })
    const libraries = [...tools.libraries]
    const integrity = pkg.kjs.integrity = {}
    mkdirSync(out,{recursive:true})
    for (const [id,hash] of Object.entries(json("artifacts.lock.json"))) {
      const path = await mavenArtifact(id,hash)
      libraries.push(path)
      cpSync(path,join(out,basename(path)))
      integrity["klib/"+basename(path)] = hash
    }
    const src = join(root,"src")
    const files = readdirSync(src).filter(f=>f.endsWith(".kt")).sort().map(f=>join(src,f))
    const name = "dev.kjs.coroutines"
    await compileKotlin(files,name,work,out,undefined,undefined,{tools,kind:"klib",libraries})
    const bridge = inspectLibrary(join(out,name+".klib"))
    integrity["klib/"+name+".klib"] = bridge.sha256
    for (const file of ["README.md","NOTICE"]) cpSync(join(root,file),join(stage,file))
    cpSync(resolve(root,"../../LICENSE"),join(stage,"LICENSE"))
    writeFileSync(join(stage,"package.json"),JSON.stringify(pkg,null,2)+"\n")
    mkdirSync(dest,{recursive:true})
    const args = ["pack","--json","--ignore-scripts","--pack-destination",dest]
    const npm = process.env.npm_execpath
    const stdout = execFileSync(npm ? process.execPath : "npm",npm ? [npm,...args] : args,{cwd:stage,encoding:"utf8"})
    return join(dest,JSON.parse(stdout)[0].filename)
  } finally {
    rmSync(work,{recursive:true,force:true})
  }
}
if (resolve(process.argv[1])===fileURLToPath(import.meta.url)) console.log(await packCoroutines())
