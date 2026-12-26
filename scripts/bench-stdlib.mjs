// Compare the same ESM graph against the original and tree-shakeable runtimes.
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join, resolve } from "node:path"
import { create } from "tar"
import { installConsumer, stageConsumer, stageTypeScript } from "./klib.mjs"

const root = resolve(import.meta.dirname,"..")
const dir = realpathSync(mkdtempSync(join(tmpdir(),"kjs-runtime-study-")))
try {
  const { vendor } = stageConsumer(join(dir,"klib"),{reference:true})
  const app = join(dir,"stdlib-vite")
  stageTypeScript(app,vendor,{vite:true})
  const control = join(app,"controls")
  mkdirSync(control)
  cpSync(join(vendor,"reference.mjs"),join(control,"reference.mjs"))
  cpSync(join(root,"LICENSE"),join(app,"LICENSE"))
  cpSync(join(root,"packages/stdlib/NOTICE"),join(app,"NOTICE"))
  installConsumer(app)
  for (const task of ["check","bench"]) execFileSync("npm",["run",task],{cwd:app,stdio:"inherit"})
  if (process.argv.includes("--pack")) {
    const release = join(root,"release")
    mkdirSync(release,{recursive:true})
    const file = join(release,"stdlib-vite.tar.gz")
    await create({cwd:dir,file,gzip:true,portable:true,filter:path=>!["node_modules","dist"].includes(basename(path))},[basename(app)])
    console.log("[stdlib]",file)
  }
} finally {
  rmSync(dir,{recursive:true,force:true})
}
