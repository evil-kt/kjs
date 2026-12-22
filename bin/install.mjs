// npm runs dependency hooks before it saves a newly added dependency to
// package.json. Only initialize the package directly owning this installation.
import { existsSync, readFileSync, realpathSync, readdirSync } from "node:fs"
import { basename, dirname, join, resolve } from "node:path"

const env = process.env
const read = path => JSON.parse(readFileSync(path, "utf8"))
const declares = pkg => pkg.dependencies?.kjs || pkg.devDependencies?.kjs || pkg.optionalDependencies?.kjs
function isTransitive(modules) {
  for (const entry of readdirSync(modules)) {
    if (entry.startsWith(".") || entry === "kjs") continue
    const children = entry.startsWith("@") ? readdirSync(join(modules, entry)).map(child => join(entry, child)) : [entry]
    for (const child of children) {
      const path = join(modules, child, "package.json")
      if (!existsSync(path)) continue
      const pkg = read(path)
      if (pkg.dependencies?.kjs || pkg.optionalDependencies?.kjs || pkg.peerDependencies?.kjs) return true
    }
  }
  return false
}
async function install() {
  if (!env.INIT_CWD || env.npm_config_global === "true" || env.KJS_SKIP_INSTALL === "1") return
  const home = resolve(import.meta.dirname, "..")
  const modules = dirname(home)
  if (basename(modules) !== "node_modules" || basename(home) !== "kjs") return
  const root = realpathSync(env.INIT_CWD)
  const manifest = join(root, "package.json")
  if (!existsSync(manifest)) return
  const pkg = read(manifest)
  if (pkg.name === "kjs" || pkg.kjs?.format) return
  const existing = existsSync(join(root, "kotlin.json"))
  if (!declares(pkg) && !(existing || (root === dirname(modules) && env.npm_command === "install" &&
      !pkg.workspaces && !isTransitive(modules)))) return
  if (root !== dirname(modules) && !root.startsWith(dirname(modules) + "/")) return
  if (!existing && !(pkg.kjs && !pkg.kjs.platforms)) {
    const { initialize } = await import("../tool/init.mjs")
    initialize(root, { version: env.KJS_KOTLIN_VERSION || env.npm_config_kotlin_version,
      platform: env.KJS_PLATFORM || env.npm_config_kjs_platform })
  }
  if (env.npm_config_offline === "true") env.KJS_OFFLINE = "1"
  const { setup } = await import("../tool/index.mjs")
  await setup(root, { prefetchOnly: true })
}
// A network outage must not make npm ci unusable. The same check is performed
// by setup/build/import with full diagnostics before the first compilation.
await install().catch(error => console.warn("[kjs] setup deferred: " + error.message))
