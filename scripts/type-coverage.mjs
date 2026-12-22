import { join, resolve } from "node:path"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { provision } from "../lib/toolchain.js"
import { generate, projectApi } from "../tool/api.mjs"
import { projectAt, sources } from "../tool/project.mjs"
import { prepareInputs } from "../tool/compile.mjs"
import { compileWithInference } from "../tool/compiler.mjs"

// Collect only first-pass FIR requests. No source changes, Vite, dirty caches
// or materialization requests contribute to the coverage numerator.
const repo = resolve(import.meta.dirname, "..")
const cache = join(repo, ".kjs")
mkdirSync(cache, { recursive: true })
const out = []
const original = process.env.KJS_INFERENCE_TRACE
for (const project of ["query", "kvue-jso", "kvue-vite", "type-system"]) {
  const work = mkdtempSync(join(cache, "type-coverage-"))
  try {
    const trace = process.env.KJS_INFERENCE_TRACE = join(work, "calls.tsv")
    let api, tools, inputs
    if (project === "query") {
      const dir = join(repo, "experiments/query")
      api = generate(join(dir, "db.ts"), JSON.parse(readFileSync(join(dir, "npm.json"), "utf8")))
      api.files = [api.kotlin, ...api.npm.values()].map((code, i) => {
        const path = join(work, "Api" + i + ".kt")
        writeFileSync(path, code)
        return path
      })
      tools = await provision()
      inputs = [join(dir, "demo/src/Query.kt")]
    } else {
      const p = projectAt(join(repo, "examples", project))
      api = projectApi(p)
      tools = await provision(p.tools)
      const { kotlin } = sources(p)
      inputs = [...kotlin, ...prepareInputs(p, api, tools, work, false, kotlin)]
    }
    await compileWithInference(api, inputs, "sample", work, join(work, "out"),
      { ...tools, tools, discoverOnly: true })
    const lines = readFileSync(trace, "utf8").trim().split("\n").map(l => l.split("\t"))
    const id = new Set()
    const data = { project, local: 0, prepared: 0, typescript: 0, dynamic: 0, cache: 0, expand: 0, member: 0, plan: 0 }
    for (const [stage, route, name, key, result, , why] of lines) {
      if (stage !== "resolve") continue
      if (["plan", "expand", "member", "cache"].includes(route)) { data[route]++; continue }
      if (route === "failure" || result === "invalid") throw new Error("Unexpected " + route + " " + name)
      if (id.has(key)) continue
      id.add(key)
      data[route]++
      if (route === "typescript") console.log(project, name, result, "—", why)
    }
    out.push({ ...data, distinct: id.size, "no checker call": ((data.local + data.prepared) / id.size * 100).toFixed(1) + "%" })
  } finally {
    rmSync(work, { recursive: true, force: true })
    if (original === undefined) delete process.env.KJS_INFERENCE_TRACE
    else process.env.KJS_INFERENCE_TRACE = original
  }
}
console.table(out)
