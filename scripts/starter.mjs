import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { create } from "tar"

const root = resolve(import.meta.dirname, "..")
const release = join(root, "release")
const jso = process.argv.includes("--jso")
const types = process.argv.includes("--types")
const example = types ? "type-system" : jso ? "kvue-jso" : "kvue-vite"
const sample = join(root, "examples", example)
const stage = mkdtempSync(join(tmpdir(), "kjs-starter-"))
const project = join(stage, example)
const manifest = path => JSON.parse(readFileSync(join(path, "package.json"), "utf8"))
const tool = manifest(root)
const name = tool.name + "-" + tool.version + ".tgz"
const npm = (cwd, ...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
  cwd, stdio: "inherit",
})
try {
  mkdirSync(release, { recursive: true })
  npm(root, "pack", "--pack-destination", release)
  mkdirSync(join(project, "vendor"), { recursive: true })
  cpSync(join(release, name), join(project, "vendor", name))
  const files = jso || types ? ["run.mjs"] : ["index.html", "tsconfig.json", "vite.config.ts"]
  for (const file of ["src", "kotlin.json", "README.md", ".gitignore", ...files]) {
    cpSync(join(sample, file), join(project, file), { recursive: true })
  }
  const pkg = manifest(sample)
  if (!types) {
    cpSync(join(root, "examples/kvue-vite/vendor"), join(project, "vendor"), { recursive: true })
    pkg.dependencies["@icecreamqaq/kvue"] = manifest(join(root, "examples/kvue-vite")).dependencies["@icecreamqaq/kvue"]
  }
  const kotlin = JSON.parse(readFileSync(join(project, "kotlin.json"), "utf8"))
  kotlin.$schema = "./node_modules/kjs/schemas/kotlin.schema.json"
  writeFileSync(join(project, "kotlin.json"), JSON.stringify(kotlin, null, 2) + "\n")
  pkg.devDependencies.kjs = "file:./vendor/" + name
  writeFileSync(join(project, "package.json"), JSON.stringify(pkg, null, 2) + "\n")
  npm(project, "install", "--package-lock-only", "--no-fund", "--no-audit", "--ignore-scripts")
  const output = join(release, example + "-starter.tar.gz")
  await create({ cwd: stage, file: output, gzip: true, portable: true }, [example])
  console.log("Starter → " + output)
} finally {
  rmSync(stage, { force: true, recursive: true })
}
