import test from "node:test"
import assert from "node:assert/strict"
import {existsSync,readFileSync} from "node:fs"
import {join} from "node:path"
import {pluginDir} from "../tool/compiler.mjs"
import {kmrFiles,kmrJar} from "../tool/kmr.mjs"
import {selectedKmrSources} from "../scripts/kmr-sources.mjs"
import {provision} from "../lib/toolchain.js"

test("CLI, editor import and resident compiler use one KMR ABI without loading IDE classes", async () => {
  const tools=await provision()
  const model=kmrFiles(readFileSync(join(import.meta.dirname,"..",kmrJar)),selectedKmrSources().sha256)
  const plugin=await pluginDir(tools)
  const editor=await pluginDir(tools,false,true)
  const runner=await pluginDir(tools,true)
  assert.notEqual(plugin,editor)
  for (const [name,bytes] of Object.entries(model)) {
    if (!name.startsWith("dev/evilkt/kmr/")) continue
    assert.equal(existsSync(join(runner,name)),false,"duplicate class in runner: "+name)
    for (const target of [plugin,editor]) {
      const file=join(target,name)
      if (name.startsWith("dev/evilkt/kmr/ide/") ||
          (target===plugin && name.startsWith("dev/evilkt/kmr/k2/"))) assert.equal(existsSync(file),false,name)
      else assert.deepEqual(readFileSync(file),Buffer.from(bytes),name)
    }
  }
  // Check linkage as well as shipping files. A bundled but unused KMR model
  // must not pass as a host migration.
  for (const [dir,client,contract] of [
    [plugin,"query/TsType","type/KType"],
    [plugin,"query/Inference","compiler/ProjectionSession"],
    [plugin,"query/KmrProjection","compiler/ProjectionScope"],
    [runner,"dev/SourceAbi","compiler/LookupIndex"],
    [editor,"query/KmrCapture","k2/FirSnapshots"]
  ]) {
    const caller=readFileSync(join(dir,"dev/kjs/"+client+".class"))
    assert.ok(caller.includes("dev/evilkt/kmr/"+contract),client+" must link "+contract)
  }
})
