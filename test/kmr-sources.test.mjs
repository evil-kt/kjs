import assert from "node:assert/strict"
import test from "node:test"
import {appendFileSync,cpSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {posix,join} from "node:path"
import {bundled,readKmrSources,syncKmr} from "../scripts/kmr-sources.mjs"

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"kmr sources, "))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const checkout=join(dir,"kmr")
  cpSync(bundled,checkout,{recursive:true})
  return {checkout,dest:join(dir,"copy")}
}

test("the KMR source pin includes common declarations, the JVM actual and the CLI-only K2 reader",()=>{
  const {files,common,jvm}=readKmrSources(bundled)
  assert.ok(files.has("LICENSE"))
  assert.ok(common.every(f=>f.includes("/src/commonMain/kotlin/")))
  assert.ok(common.some(f=>f.endsWith("/Monitor.kt")))
  assert.ok(common.some(f=>f.endsWith("/SymbolEdits.kt")))
  assert.deepEqual(jvm.map(f=>f.split("/").pop()),["JvmMonitor.kt","FirSnapshots.kt"])
  assert.equal(files.size,common.length+jvm.length+1)
})

test("source updates preserve bytes and track edits, additions and removals without generated archives",t=>{
  const {checkout,dest}=fixture(t)
  rmSync(join(checkout,"kmr.lock.json"))
  const original=syncKmr(checkout,dest)
  assert.equal(original.sha256,readKmrSources(bundled).sha256)
  const src=posix.join(posix.dirname(original.common[0]),"Extra.kt")
  writeFileSync(join(checkout,src),"package dev.evilkt.kmr.compiler\n")
  const extra=syncKmr(checkout,dest)
  assert.notEqual(original.sha256,extra.sha256)
  assert.ok(extra.files.has(src))
  rmSync(join(checkout,src))
  const bridge=original.jvm[1]
  appendFileSync(join(checkout,bridge),"\n// new capture\n")
  const current=syncKmr(checkout,dest)
  assert.notEqual(current.sha256,original.sha256)
  assert.deepEqual(readFileSync(join(dest,bridge)),readFileSync(join(checkout,bridge)))
  assert.ok(!existsSync(join(dest,src)))
  assert.equal(readKmrSources(bundled).sha256,original.sha256)
})

test("a corrupt snapshot is rejected before compilation and sync protects local edits",t=>{
  const {checkout,dest}=fixture(t)
  const {common}=syncKmr(checkout,dest)
  appendFileSync(join(dest,common[0]),"\n// unpinned\n")
  assert.throws(()=>readKmrSources(dest),/does not match/)
  assert.throws(()=>syncKmr(checkout,dest),/local changes/)
  assert.throws(()=>syncKmr(checkout,checkout),/must differ/)
  assert.throws(()=>syncKmr(undefined,dest),/Usage/)
})
