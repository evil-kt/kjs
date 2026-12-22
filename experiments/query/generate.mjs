import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { generate as createApi } from "../../tool/api.mjs"

export const root = import.meta.dirname
export const bindings = join(root, "demo/src/QueryApi.kt")
export const generate = (source = join(root, "db.ts"), packages = {}) => createApi(source, packages)

function writeIfChanged(path, contents) {
  let previous
  try { previous = readFileSync(path, "utf8") }
  catch (error) { if (error.code !== "ENOENT") throw error }
  if (previous !== contents) writeFileSync(path, contents)
}

export function updateBindings() {
  const api = generate(undefined, JSON.parse(readFileSync(join(root, "npm.json"), "utf8")))
  writeIfChanged(bindings, api.kotlin)
  const files = [bindings]
  for (const [alias, kt] of api.npm) {
    const path = join(root, "demo/src", "Npm_" + alias + ".kt")
    writeIfChanged(path, kt)
    files.push(path)
  }
  return { ...api, files }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log("Generated", updateBindings().files)
}
