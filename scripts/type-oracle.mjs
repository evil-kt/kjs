import { spawnSync } from "node:child_process"
import { join, resolve, delimiter } from "node:path"
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { compilePlugin } from "../lib/kotlin.js"
import { provision } from "../lib/toolchain.js"
import { withInference } from "../tool/service.mjs"

const root = resolve(import.meta.dirname, "..")
const tools = await provision()
const tool = {...tools,compiler:[...tools.compiler,join(root,"lib/kjs-kmr.jar")]}
const read = file => readFileSync(join(root, file), "utf8")
const cache = join(root, ".kjs")
mkdirSync(cache, { recursive: true })
const work = mkdtempSync(join(cache, "oracle-"))
try {
  await compilePlugin([join(root, "compiler/fir"), join(root, "integration/TypeOracle.kt")], work, tool)
  const contract = read("examples/type-system/src/Types.kt").split('"""')[1]
  const bench = process.argv.includes("bench")
  const header = read("integration/types.d.ts") + "\n" + read("integration/type-matrix.d.ts") +
    (bench ? '\nexport * as vue from "vue"\n' : "")
  const npm = bench ? { vue: { package:"vue", exports:["ref","reactive","computed","watch"] } } : undefined
  await withInference(header, socket => {
    const result = spawnSync(tool.java, ["-cp", [...tool.compiler, work].join(delimiter),
      "dev.kjs.query.TypeOracleKt", socket, ...process.argv.slice(2)], {
      stdio: "inherit", env: { ...process.env, KJS_INFERENCE_MODE: "checker", KJS_INFERENCE_TRACE: undefined }
    })
    if (result.error) throw result.error
    if (result.status !== 0) process.exitCode = 1
  }, root, { contracts: [contract], npm })
} finally {
  rmSync(work, { recursive: true, force: true })
}
