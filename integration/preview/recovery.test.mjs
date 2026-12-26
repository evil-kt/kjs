import assert from "node:assert/strict"
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { cacheRoot } from "../../lib/toolchain.js"
import { runtimeDir } from "../../lib/runtime-packages.js"
import { consumer } from "./consumer.mjs"

test("PRE-07 clean install, offline repair, rollback and ownership",t=>{
  const {path,read,write,install,kjs,run,npm,env}=consumer(t)
  const cache=path(".kjs/test-cache")
  mkdirSync(cache,{recursive:true})
  for(const sub of ["files","builtins","jre","plugins"]) if (existsSync(join(cacheRoot,sub)))
    symlinkSync(join(cacheRoot,sub),join(cache,sub),"dir")
  env.KJS_CACHE=cache
  env.KJS_OFFLINE="1"
  write("host.json",{name:"preview",extends:["kotlin","es"]})
  write("kotlin.json",{name:"app",platform:"./host.json",ksp:[],dependencies:[],compilerPlugins:["kjs"],plugins:[]})
  write("src/Book.kt",'class Book(val title:String)\nfun current()=Book("ready")')
  const config=read("kotlin.json"),host=read("host.json")
  install()
  kjs("init","--platform","none")
  assert.equal(read("kotlin.json"),config)
  const spec=JSON.parse(read("node_modules/@evil-kt/kjs/lib/runtime.lock.json")).stdlib
  const privateRuntime=runtimeDir(cache,spec)
  const sharedRuntime=runtimeDir(cacheRoot,spec)
  assert.notEqual(privateRuntime,sharedRuntime)
  assert.throws(()=>kjs("setup","--offline"),/stdlib.*missing.*setup online/i)
  cpSync(sharedRuntime,privateRuntime,{recursive:true})
  const link=path("node_modules/@evil-kt/stdlib")
  const compile=()=>kjs("compile","--offline")
  const verify=()=>assert.equal(run("--input-type=module","-e",'import {current} from "./.kjs/current/app.mjs";console.log(current().title)').trim(),"ready")
  kjs("setup","--offline")
  compile()
  verify()
  const lock=read("package-lock.json")
  const pkg=read("package.json")
  npm("ci","--ignore-scripts","--offline")
  kjs("setup","--offline")
  assert.equal(realpathSync(link),privateRuntime)
  unlinkSync(link)
  assert.match(compile(),/cache hit/)
  assert.equal(realpathSync(link),privateRuntime)
  const file=join(privateRuntime,"dist/stdlib.mjs")
  for(const mode of ["broken","missing"]) {
    if (mode==="missing") unlinkSync(file)
    else writeFileSync(file,"broken")
    assert.throws(compile,/invalid cached npm package.*stdlib.*integrity.*setup online/i)
    cpSync(join(sharedRuntime,"dist/stdlib.mjs"),file)
    compile()
    verify()
  }
  for(const artifact of ["Book.mjs","Book.export.mjs","Book.export.d.mts"]) {
    const file=path(".kjs/current/kotlin_app/"+artifact)
    unlinkSync(file)
    assert.doesNotMatch(compile(),/cache hit/)
    assert.ok(readFileSync(file).length>0)
    verify()
  }
  write("host.json","{")
  assert.throws(compile,/host.json/)
  verify()
  write("host.json",host)
  assert.match(compile(),/cache hit/)
  unlinkSync(link)
  mkdirSync(link)
  write("node_modules/@evil-kt/stdlib/package.json",{name:"custom",version:"1"})
  assert.throws(compile,/Shared runtime conflict/)
  assert.equal(JSON.parse(read("node_modules/@evil-kt/stdlib/package.json")).name,"custom")
  rmSync(link,{recursive:true})
  symlinkSync(path("user-link"),link,"dir")
  assert.throws(()=>kjs("setup","--offline"),/Shared runtime conflict/)
  assert.ok(lstatSync(link).isSymbolicLink())
  unlinkSync(link)
  compile()
  verify()
  assert.equal(read("package-lock.json"),lock)
  assert.equal(read("package.json"),pkg)
  assert.equal(read("kotlin.json"),config)
  assert.equal(read("host.json"),host)
})
