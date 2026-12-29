import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

test("Java discovery uses the locked toolchain minimum before provisioning a JRE", async t => {
  const root = mkdtempSync(join(tmpdir(),"kjs Java discovery "))
  const cache = join(root,"cache")
  const home = join(root,"Java Home")
  const bin = join(root,"path")
  const log = join(root,"probes")
  const env = process.env
  process.env = {...env, JAVA_HOME:home, PATH:bin, KJS_CACHE:cache, KJS_OFFLINE:"1"}
  t.after(() => {
    process.env = env
    rmSync(root,{recursive:true,force:true})
  })
  const { resolveJava, versions } = await import("../lib/toolchain.js")
  const lock = JSON.parse(readFileSync(new URL("../toolchain.lock.json",import.meta.url),"utf8"))
  const entry = lock.runtimes[process.platform+"-"+process.arch]
  const minimum = versions.runtime
  const homeBin = join(home,"bin")
  const probes = () => readFileSync(log,"utf8").trim().split("\n")
  function java(dir, banner, exit=0, fd=2) {
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,"java"),`#!/bin/sh
echo "$0 $*" >> "${log}"
echo '${banner}' >&${fd}
exit ${exit}
`,{mode:0o755})
  }
  const first = join(homeBin,"java")
  const second = join(bin,"java")
  java(homeBin,`openjdk version "${minimum}.0.1" LTS`)
  java(bin,`java version "${minimum+1}-ea"`,0,1)
  assert.equal(await resolveJava(),first)
  assert.deepEqual(probes(),[first+" -version"])

  // An old, unrecognizable, broken or missing JAVA_HOME cannot shadow PATH.
  for (const [banner,code] of [
    ['java version "1.8.0_412"',0],
    [`openjdk version "${minimum-1}.0.5"`,0],
    ["Picked up JAVA_TOOL_OPTIONS: -Xmx64m",0],
    [`openjdk version "${minimum}"`,1],
  ]) {
    java(homeBin,banner,code)
    assert.equal(await resolveJava("auto"),second)
    assert.deepEqual(probes().slice(-2),[first+" -version",second+" -version"])
  }
  rmSync(first)
  assert.equal(await resolveJava("system"),second)
  delete process.env.JAVA_HOME
  assert.equal(await resolveJava(),second)
  assert.equal(existsSync(cache),false)

  java(bin,'openjdk version "17.0.1"')
  await assert.rejects(resolveJava("system"),new RegExp("Java "+minimum+"\\+ required.*PATH Java 17"))
  await assert.rejects(resolveJava(),/Missing or invalid cached file|No bundled JRE/)
  if (!entry) return

  // Simulate a cold download without contacting a server. The corrupt
  // payload must fail the original lock check and must not be installed.
  delete process.env.KJS_OFFLINE
  const fetch = t.mock.method(globalThis,"fetch",async () => new Response("not the pinned runtime"))
  await assert.rejects(resolveJava(),/SHA-256 mismatch/)
  assert.equal(fetch.mock.calls.length,1)
  assert.equal(fetch.mock.calls[0].arguments[0],entry.url)
  assert.equal(existsSync(cache),false)

  const managedBin = join(cache,"jre",entry.sha256,process.platform==="darwin"?"Contents/Home/bin":"bin")
  java(managedBin,`openjdk version "${minimum}"`)
  assert.equal(await resolveJava(),join(managedBin,"java"))
  await assert.rejects(resolveJava("system"),/Cannot start system JRE/)
  java(bin,`openjdk version "${minimum}"`)
  const before = probes()
  assert.equal(await resolveJava("managed"),join(managedBin,"java"))
  assert.deepEqual(probes(),before)
  assert.equal(await resolveJava(),second)
  assert.equal(fetch.mock.calls.length,1)
})
