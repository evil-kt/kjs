import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve, sep } from "node:path"

const repo=resolve(import.meta.dirname,"../..")
const version=JSON.parse(readFileSync(join(repo,"package.json"))).version
export const archive=process.env.KJS_TEST_CLI_ARCHIVE ? resolve(process.env.KJS_TEST_CLI_ARCHIVE) : join(repo,"release/npm/evil-kt-kjs-"+version+".tgz")

export function consumer(t,options={}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-preview-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  assert.ok(!root.startsWith(repo+sep))
  const path=name=>join(root,name)
  const write=(name,value)=>{
    mkdirSync(dirname(path(name)),{recursive:true})
    writeFileSync(path(name),typeof value==="string"?value:JSON.stringify(value,null,2)+"\n")
  }
  const read=name=>readFileSync(path(name),"utf8")
  const env={...process.env,NODE_PATH:"",...options.env}
  const run=(...args)=>execFileSync(process.execPath,args,{cwd:root,env,encoding:"utf8",stdio:"pipe"})
  const npm=(...args)=>execFileSync("npm",[...args,"--no-audit","--no-fund"],{cwd:root,env,encoding:"utf8",stdio:"pipe"})
  const bin=path("node_modules/.bin/kjs")
  const kjs=(...args)=>run(bin,...args)
  const sha=createHash("sha256").update(readFileSync(archive)).digest("hex")
  assert.equal(readFileSync(archive+".sha256","utf8").split(" ")[0],sha)
  t.diagnostic("@evil-kt/kjs@"+version+" sha256 "+sha)
  const file=basename(archive)
  copyFileSync(archive,path(file))
  const spec="file:./"+file
  write("package.json",{name:"consumer",type:"module",private:true,allowScripts:{[spec]:true,fsevents:false},
    devDependencies:{"@evil-kt/kjs":spec,...options.dependencies}})
  function install(scripts=false) {
    npm("install",...scripts?["--foreground-scripts","--ignore-scripts=false"]:["--ignore-scripts"])
    assert.equal(lstatSync(path("node_modules/@evil-kt/kjs")).isSymbolicLink(),false)
    assert.equal(kjs("--version").trim(),version)
  }
  return {root,path,read,write,install,run,npm,kjs,env}
}
