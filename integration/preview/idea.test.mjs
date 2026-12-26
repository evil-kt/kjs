import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import test from "node:test"
import { archive, consumer } from "./consumer.mjs"

const repo=resolve(import.meta.dirname,"../..")

test("PRE-06 packaged IDEA plugin and a fresh project",async t=>{
  const {install,kjs,path,write}=consumer(t)
  write("kotlin.json",{platform:"browser"})
  write("src/Book.kt","class Book(val title:String)")
  install()
  for (const name of [".idea",".kjs",".kjs-idea","build.gradle","settings.gradle.kts"]) assert.ok(!existsSync(path(name)))
  // The launcher compiles a headless test starter alongside the shipped
  // plugin. Check that all production inputs are those in the CLI archive.
  for (const dir of ["idea/src","idea/resources","compiler/fir","compiler/dev"]) {
    for(const entry of readdirSync(join(repo,dir),{recursive:true,withFileTypes:true})) {
      if (!entry.isFile() || !/\.(?:kt|xml)$/.test(entry.name)) continue
      const file=join(entry.parentPath,entry.name)
      const installed=path("node_modules/@evil-kt/kjs"+file.slice(repo.length))
      assert.ok(readFileSync(file).equals(readFileSync(installed)),entry.name)
    }
  }
  assert.match(kjs("idea","--prepare"),/IDEA sandbox ready/)
  const verify=(flags,expected)=>{
    console.log("[preview] IDEA",Object.keys(flags).join(","))
    const output=execFileSync(process.execPath,[join(repo,"scripts/idea.mjs"),"test"],{
      cwd:repo,env:{...process.env,NODE_PATH:"",KJS_TEST_CLI_ARCHIVE:archive,...flags},
      encoding:"utf8",timeout:480000,maxBuffer:8*1024*1024})
    for (const marker of expected) {
      assert.ok(output.includes(marker),marker+" missing in "+output.slice(-1200))
      t.diagnostic(marker)
    }
  }
  await t.test("Vue recovery, insertion, parameters and quick docs",()=>verify({KJS_TEST_MISSING:"1"},
    ["dismissed missing dependency notice","npm auto-import","parameter info and signatures for stateOf","[shelf] PASS"]))
  await t.test("navigation, rename and undo across Kotlin, TS, JS and Vue",()=>verify({KJS_TEST_REFERENCES:"1"},
    ["native rename, undo and redo passed","[references] PASS","renamed sources pass Kotlin and TypeScript checks"]))
  await t.test("unsaved declarations, stale replies and saved CLI diagnostics",()=>verify({
    KJS_TEST_LIVE:"1",KJS_LIVE_ROUNDS:"1",KJS_LIVE_SAVE:"1"},
    ["discarded late success and failure","20 rapid edits","[live] PASS","saved CLI diagnostics agree with the editor"]))
})
