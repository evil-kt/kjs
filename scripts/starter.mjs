import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { create } from "tar"
import { addShelfImports } from "./shelf-project.mjs"
import { treeShelf } from "./shelf-tree.mjs"

const root = resolve(import.meta.dirname, "..")
const installed = process.argv.includes("--installed")
const stock = process.argv.includes("--stock")
const release = join(root, "release",stock ? (process.argv.includes("--store") ? "native-idea" : "stock-idea") : "")
const jso = process.argv.includes("--jso")
const types = process.argv.includes("--types")
const store = process.argv.includes("--store")
const collections = process.argv.includes("--collections")
const coroutines = process.argv.includes("--coroutines")
const bindings = process.argv.includes("--bindings")
const references = process.argv.includes("--references")
const example = coroutines ? "async-books" : collections ? "native-collections" : store ? "native-store" : references ? "idea-references" : bindings ? "vue-bindings" : types ? "type-system" : jso ? "kvue-jso" : "kvue-vite"
const shelf = example==="kvue-vite"
const tree = shelf && process.argv.includes("--tree")
const direct = tree || (shelf && process.argv.includes("--imports"))
const perFile = direct || (shelf && process.argv.includes("--files"))
const shared = perFile || (shelf && process.argv.includes("--shared"))
const folder = installed ? "kvue-idea" : stock && shelf ? "kvue-stock-idea" : tree ? "kvue-vite-tree" : direct ? "kvue-vite-imports" : perFile ? "kvue-vite-files" : shared ? "kvue-vite-shared" : example
const sample = join(root, "examples", example)
const stage = mkdtempSync(join(tmpdir(), "kjs-starter-"))
const project = join(stage, folder)
const manifest = path => JSON.parse(readFileSync(join(path, "package.json"), "utf8"))
const tool = manifest(root)
const name = tool.name.replace(/^@/,"").replace("/","-") + "-" + tool.version + ".tgz"
const npm = (cwd, ...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
  cwd, stdio: "inherit",
})
try {
  mkdirSync(release, { recursive: true })
  if (!installed) npm(root, "pack", "--pack-destination", release)
  mkdirSync(join(project, "vendor"), { recursive: true })
  const packages = installed ? join(release,"npm") : release
  cpSync(join(packages, name), join(project, "vendor", name))
  const files = references ? ["tsconfig.json"] : jso || types || store || collections || coroutines ? ["run.mjs"] : ["index.html", "tsconfig.json", "vite.config.ts"]
  if (bindings) files.push("adapter/package.json","adapter/vue.mjs","adapter/kvue.mjs")
  for (const file of ["src", "kotlin.json", "README.md", ".gitignore", ...files]) {
    cpSync(join(sample, file), join(project, file), { recursive: true })
  }
  const pkg = manifest(sample)
  if (stock) pkg.scripts.idea="kjs idea"
  if (installed) {
    // The matching runtime is not on npm before release. Provide it only in
    // this portable demo; ordinary projects keep their managed runtime.
    const runtime=JSON.parse(readFileSync(join(root,"lib/runtime.lock.json"),"utf8")).stdlib
    const file="evil-kt-stdlib-"+runtime.version+".tgz"
    cpSync(join(packages,file),join(project,"vendor",file))
    pkg.devDependencies[runtime.name]="file:./vendor/"+file
  }
  if ((stock || installed) && shelf) {
    const adapter=join(root,"examples/kvue-editor")
    for (const file of ["package.json","editor.mjs"]) cpSync(join(adapter,file),join(project,"editor",file))
    cpSync(join(adapter,"README.md"),join(project,"README.md"))
    pkg.devDependencies[manifest(adapter).name]="file:./editor"
  }
  if (shelf || jso || bindings) {
    cpSync(join(root, "examples/kvue-vite/vendor"), join(project, "vendor"), { recursive: true })
    pkg.dependencies["@icecreamqaq/kvue"] = manifest(join(root, "examples/kvue-vite")).dependencies["@icecreamqaq/kvue"]
  }
  const kotlin = JSON.parse(readFileSync(join(project, "kotlin.json"), "utf8"))
  if (direct) addShelfImports(project,pkg)
  if (tree) treeShelf(project)
  kotlin.$schema = "./node_modules/@evil-kt/kjs/schemas/kotlin.schema.json"
  writeFileSync(join(project, "kotlin.json"), JSON.stringify(kotlin, null, 2) + "\n")
  pkg.devDependencies[tool.name] = "file:./vendor/" + name
  writeFileSync(join(project, "package.json"), JSON.stringify(pkg, null, 2) + "\n")
  npm(project, "install", "--package-lock-only", "--no-fund", "--no-audit", "--ignore-scripts")
  const output = join(release, folder + "-starter.tar.gz")
  await create({ cwd: stage, file: output, gzip: true, portable: true }, [folder])
  console.log("Starter → " + output)
} finally {
  rmSync(stage, { force: true, recursive: true })
}
