import { existsSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { readJSON } from "./config.mjs"
import { validateVersions, versions } from "../lib/toolchain.js"

export function initialize(root, options = {}) {
  const file = join(root, "kotlin.json")
  if (existsSync(file)) return false
  const manifest = join(root, "package.json")
  const previous = existsSync(manifest) ? readJSON(manifest).kjs : undefined
  const legacy = previous && !previous.format && !previous.platforms ? previous : undefined
  const version = options.version || legacy?.kotlin || versions.kotlin
  validateVersions({ kotlin: version })
  const config = {
    $schema: existsSync(join(root, "node_modules/@evil-kt/kjs/schemas/kotlin.schema.json")) ?
      "./node_modules/@evil-kt/kjs/schemas/kotlin.schema.json" : relative(root, resolve(import.meta.dirname, "../schemas/kotlin.schema.json")),
    name: legacy?.module ?? "app",
    platform: options.platform ?? (legacy ? "browser" : ["kotlin", "es"]),
    compilerOptions: { version },
    ...(legacy ? { runtime: legacy.runtime, java: legacy.java, typescript: { api: legacy.api, npm: legacy.npm },
      libraries: legacy.libraries, trustedPlugins: legacy.trustedPlugins ?? [] } : {})
  }
  writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { flag: "wx" })
  return true
}
