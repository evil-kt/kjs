import { existsSync, globSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, extname, join, resolve } from "node:path"

const local = new URL("./kjs-kmr.mjs", import.meta.url)
const wasm = new URL("../compiler/kmr/build/compiler/kjs-kmr.mjs", import.meta.url)
const full = new URL("../compiler/kmr/build/full/kjs-kmr.mjs", import.meta.url)
const js = new URL("../compiler/kmr/build/bootstrap-js/kjs-kmr.mjs", import.meta.url)
export const usage = "kjs <compile|check> --backend=kmr [root | file.kt ...] [-o output.mjs] [--klib path ...] [--main]"

function inputs(args) {
  const single = resolve(args[0] || ".")
  if (args.length > 1 || !statSync(single).isDirectory()) {
    return { files: args.map(f => resolve(f)), name: "main" }
  }
  const config = join(single, "kotlin.json")
  const project = existsSync(config) ? JSON.parse(readFileSync(config, "utf8")) : {}
  const name = project.name || "main"
  if (project.compiler?.moduleKind && project.compiler.moduleKind !== "es")
    throw Error("KMR currently emits ES modules only")
  const patterns = project.include ?? (existsSync(config) ? ["src/**/*.kt"] : ["**/*.kt"])
  const files = globSync(patterns, {cwd: single, exclude: project.exclude || ["**/node_modules/**", "**/build/**", "**/.kjs/**"]})
    .filter(f => f.endsWith(".kt")).map(f => resolve(single, f))
  const main = project.compiler?.main === "call" ||
    (existsSync(config) && !project.compiler?.main && (project.output?.type ?? "application") === "application")
  return {files, name, main, output: join(single, ".kjs/kmr", name.replace(/[^A-Za-z0-9_.-]/g, "_") + ".mjs")}
}

export async function kmrCommand([cmd, ...args], values) {
  if (values.help) return console.log(usage)
  if (!["compile", "check"].includes(cmd) || (cmd === "check" && values.out)) throw Error(usage)
  const unsupported = Object.keys(values).filter(key => !["backend", "klib", "out", "main", "offline"].includes(key))
  if (unsupported.length) throw Error("Unsupported KMR option: --" + unsupported[0])
  const {files, name, main, output} = inputs(args)
  const paths = [...new Set(files)].sort()
  if (!paths.length || paths.some(f => !f.endsWith(".kt"))) throw Error("Expected Kotlin sources (.kt)")
  const dest = values.out ?? output
  if (dest && dest !== "-" && extname(dest) !== ".mjs") throw Error("Expected a .mjs output")
  const compiler = existsSync(local) ? local : values.backend === "kmr-full" ? full : values.backend === "kmr-js" ? js : wasm
  if (!existsSync(compiler)) throw Error("Build the experimental backend first with npm run " +
    (compiler === full ? "bootstrap:kmr-full" : compiler === js ? "bootstrap:kmr" : "build:kmr"))
  const {compileKotlin} = await import(compiler)
  const libraries = values.klib ?? [new URL("stdlib-headers.klib", compiler)]
  const code = compileKotlin(name, paths, paths.map(f => readFileSync(f, "utf8")),
    libraries.map(f => readFileSync(f).toString("base64")), values.main ?? main ?? false)
  if (cmd === "check") return
  if (!dest || dest === "-") return process.stdout.write(code)
  const file = resolve(dest)
  mkdirSync(dirname(file), {recursive: true})
  const temporary = file + "." + process.pid + ".tmp"
  writeFileSync(temporary, code, {flag: "wx"})
  try {
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, {force: true})
  }
  console.log(file)
}
