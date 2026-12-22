import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { basename, join } from "node:path"
import { processKotlin } from "../../tool/ksp.mjs"
import { dependencies } from "./dependencies.mjs"

const root = import.meta.dirname
export function processComponents(api, work, deps) {
  const src = join(work, "src")
  cpSync(join(root, "src"), src, { recursive: true })
  for (const path of api.files) cpSync(path, join(src, basename(path)))
  const files = processKotlin(work, [src], "directory", work, deps)
  const entry = files.find(file => basename(file) === "DirectoryKVueGenerated.kt")
  if (!entry || !readFileSync(entry, "utf8").includes("object DirectoryVue")) throw new Error("Missing KVUE definition")
  console.log("KVUE KSP → DirectoryVue")
  return entry
}

// Copy only generated declarations and KLIBs into the ignored build directory.
// The editor opens the actual component sources, never the user's KVUE checkout.
export async function prepareIdea(api) {
  const work = mkdtempSync(join(root, "../../.kjs/kvue-idea-"))
  try {
    const deps = await dependencies()
    const generated = processComponents(api, work, deps)
    for (const file of [generated, ...api.files]) {
      cpSync(file, join(root, "build/ide", basename(file)))
    }
    const names = ["dom", "kvue-runtime", "kvui"]
    deps.libraries.forEach((file, i) => cpSync(file, join(root, "build/libs", names[i] + ".klib")))
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
