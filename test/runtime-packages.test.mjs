import assert from "node:assert/strict"
import test from "node:test"
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { linkRuntime, packageManager } from "../lib/runtime-packages.js"

test("package manager selection respects the project, workspace and explicit override",t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs workspace-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,".git"))
  const module=join(root,"module")
  mkdirSync(module)
  const select=env=>packageManager(module,env??{}).id
  assert.equal(select(),"npm")
  assert.equal(select({npm_config_user_agent:"bun/1.3.6"}),"bun")
  assert.equal(select({npm_execpath:"/test/pnpm.cjs"}),"pnpm")
  for (const [file,manager] of [["deno.jsonc","deno"],["deno.lock","deno"],["bun.lockb","bun"],
    ["bun.lock","bun"],["pnpm-lock.yaml","pnpm"],["yarn.lock","yarn"],["package-lock.json","npm"]]) {
    writeFileSync(join(root,file),"")
    assert.equal(select(),manager)
    rmSync(join(root,file))
  }
  writeFileSync(join(root,".npmrc"),"")
  writeFileSync(join(root,"pnpm-workspace.yaml"),"")
  assert.equal(packageManager(module,{}).configs.get(".npmrc"),join(root,".npmrc"))
  writeFileSync(join(module,".npmrc"),"")
  assert.equal(packageManager(module,{}).configs.get(".npmrc"),join(module,".npmrc"))
  writeFileSync(join(module,"bun.lock"),"")
  assert.equal(select(),"bun")
  writeFileSync(join(module,"yarn.lock"),"")
  assert.throws(()=>select(),/Multiple package managers/)
  assert.equal(select({npm_config_user_agent:"yarn/4.19.0"}),"yarn")
  writeFileSync(join(root,"package.json"),JSON.stringify({packageManager:"pnpm@10.34.10"}))
  assert.equal(select(),"pnpm")
  writeFileSync(join(module,"package.json"),JSON.stringify({packageManager:"deno@2.9.10"}))
  assert.equal(select(),"deno")
  assert.equal(select({KJS_PACKAGE_MANAGER:"npm"}),"npm")
  assert.throws(()=>select({KJS_PACKAGE_MANAGER:"invalid"}),/Unsupported package manager/)
})

test("managed links survive cache moves and pruning without replacing user installations",t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs link-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const a=join(root,"old cache"),b=join(root,"new cache")
  const link=join(root,"node_modules/@evil-kt/stdlib")
  mkdirSync(a)
  mkdirSync(b)
  linkRuntime(root,a)
  assert.equal(readlinkSync(link),a)
  const first=lstatSync(link,{bigint:true}).ctimeNs
  linkRuntime(root,a)
  assert.equal(lstatSync(link,{bigint:true}).ctimeNs,first)
  rmSync(a,{recursive:true})
  linkRuntime(root,b)
  assert.equal(realpathSync(link),b)
  unlinkSync(link)
  linkRuntime(root,b)
  assert.equal(realpathSync(link),b)

  // Even an identically targeted symlink that replaced our own is foreign.
  unlinkSync(link)
  const directoryLink=process.platform==="win32" ? "junction" : "dir"
  symlinkSync(b,link,directoryLink)
  mkdirSync(a)
  assert.throws(()=>linkRuntime(root,a),/Shared runtime conflict/)
  assert.equal(readlinkSync(link),b)
  unlinkSync(link)
  symlinkSync(join(root,"missing"),link,directoryLink)
  assert.throws(()=>linkRuntime(root,a),/Shared runtime conflict/)
  assert.equal(readlinkSync(link),join(root,"missing"))
  unlinkSync(link)
  mkdirSync(link)
  writeFileSync(join(link,"package.json"),"user package")
  assert.throws(()=>linkRuntime(root,b),/Shared runtime conflict/)
  linkRuntime(root,b,false)
  assert.equal(readFileSync(join(link,"package.json"),"utf8"),"user package")
})
