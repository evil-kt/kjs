import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join, resolve } from "node:path"
import test from "node:test"
import { strToU8, zipSync } from "fflate"
import { validateVersions } from "../lib/toolchain.js"
import { openIdeaProject } from "../tool/idea.mjs"

test("language and API levels follow the pinned compiler",()=>{
  for (const [kotlin,minimum] of [["2.5.0","2.2"],["2.4.21","2.0"]]) {
    const check=(languageVersion,apiVersion)=>validateVersions({kotlin,compilerOptions:{languageVersion,apiVersion}})
    check(minimum,minimum)
    assert.throws(()=>check(minimum,"2.3"),/apiVersion 2.3.*Set compilerOptions/)
    assert.throws(()=>check("2.9"),/invalid languageVersion 2.9/)
    assert.throws(()=>check("1.9"),/invalid languageVersion 1.9/)
  }
})

test("diagnose plugin, KLIB, cache and system Java failures and recover",async t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-diagnostic-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(path,obj)=>writeFileSync(join(root,path),typeof obj==="string"?obj:JSON.stringify(obj))
  const run=(cmd,env={})=>execFileSync(process.execPath,[resolve(import.meta.dirname,"../bin/kjs.mjs"),cmd,"--offline"],
    {cwd:root,encoding:"utf8",stdio:"pipe",env:{...process.env,...env}})
  mkdirSync(join(root,"src"))
  mkdirSync(join(root,"node_modules/example"),{recursive:true})
  put("src/Book.kt","class Book")
  put("package.json",{name:"demo",dependencies:{example:"*"}})
  put("kotlin.json",{platform:"kotlin",runtime:"system"})
  const dependency=kjs=>put("node_modules/example/package.json",{name:"example",version:"1.0.0",kjs:{format:1,...kjs}})
  dependency({processors:["./processor.jar"],ksp:"1.2"})
  assert.throws(()=>run("setup"),/example@1.0.0.*ksp version 1.2.*Expected/)
  dependency({compilerPlugins:["./plugin.jar"],kotlin:"2.4.21"})
  assert.throws(()=>run("setup"),/example@1.0.0.*kotlin version 2.4.21.*2.5.0/)
  dependency({libraries:["./future.klib"]})
  writeFileSync(join(root,"node_modules/example/future.klib"),zipSync({"default/manifest":strToU8(
    "unique_name=future\nbuiltins_platform=JS\nabi_version=2.9.0\n")}))
  assert.throws(()=>run("setup"),/future.*ABI 2.9.0.*Kotlin 2.5.0/)
  dependency({})
  writeFileSync(join(root,"java"),'#!/bin/sh\necho \'openjdk version "17.0.1"\' >&2\n',{mode:0o755})
  assert.throws(()=>run("setup",{JAVA_HOME:join(root,"absent"),PATH:root+delimiter+process.env.PATH}),/system JRE.*JAVA_HOME.*PATH Java 17/)
  assert.throws(()=>run("setup",{KJS_CACHE:join(root,"empty")}),/cached.*missing.*setup online/i)
  run("setup")
  run("compile")
  let ready=false
  const service=await openIdeaProject(root,event=>{if(event.event==="model")ready=true})
  await service.close()
  assert.ok(ready)
})
