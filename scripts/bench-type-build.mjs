import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { provision } from "../lib/toolchain.js"
import { projectAt, sources } from "../tool/project.mjs"
import { projectApi } from "../tool/api.mjs"
import { prepareInputs } from "../tool/compile.mjs"
import { compileWithInference, pluginDir } from "../tool/compiler.mjs"

const root = resolve(import.meta.dirname, "..")
const p = projectAt(join(root, "examples/type-system"))
const tools = await provision(p.tools)
await pluginDir(tools)
const api = projectApi(p)
const inputs = sources(p).kotlin
mkdirSync(p.cache, { recursive: true })
// Measure actual single-pass KLIB builds, without downloads or a JS link.
const times = []
for(let i=0;i<5;i++) {
  const work = mkdtempSync(join(p.cache, "klib-build-"))
  try {
    prepareInputs(p, api, tools, work)
    const start = performance.now()
    await compileWithInference(api, inputs, p.module, work, join(work, "out"), { ...tools, tools, kind: "klib" })
    const elapsed = Math.round(performance.now()-start)
    assert.ok(!existsSync(join(work,p.module+".shapes.kt")))
    assert.ok(existsSync(join(work,"out",p.module+".klib")))
    times.push(elapsed)
    console.log("single-pass KLIB",elapsed,"ms")
  } finally { rmSync(work,{recursive:true,force:true}) }
}
console.log("median",times.sort((a,b)=>a-b)[2],"ms")
