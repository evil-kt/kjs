import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const repo = resolve(import.meta.dirname, "..")
const json = path => JSON.parse(readFileSync(path,"utf8"))

// Use the same packed dependencies in the standalone starter and the
// benchmark. Do not change a developer's application or its lockfile.
export function addShelfStdlib(project, pkg, kotlin, files = false) {
  const {name,version} = json(join(repo,"packages/stdlib/package.json"))
  const filename = "evil-kt-stdlib-" + version + ".tgz"
  mkdirSync(join(project,"vendor"),{recursive:true})
  cpSync(join(repo,"examples/klib/consumer/vendor",filename), join(project,"vendor",filename))
  pkg.dependencies[name] = "file:./vendor/" + filename
  kotlin.output = {...kotlin.output,stdlib:name}
  if (files) {
    const opts = kotlin.compilerOptions ??= {}
    opts.freeCompilerArgs = [...(opts.freeCompilerArgs ?? []), "-Xir-per-file"]
  }
}

export function addShelfImports(project,pkg) {
  const src = join(project,"src")
  cpSync(join(repo,"examples/kvue-vite/direct"),project,{recursive:true})
  Object.assign(pkg.scripts,{dev:"vite",build:"vite build",preview:"vite preview"})
  const edit = (file,from,to) => {
    const path = join(src,file)
    const before = readFileSync(path,"utf8")
    if (!before.includes(from)) throw Error("Cannot find "+from+" in "+file)
    writeFileSync(path,before.replace(from,to))
  }
  edit("catalog.ts",'"virtual:kotlin"','"./Progress.kt"')
  edit("ShelfHeader.kt",'"私人阅读空间"',"headerTitle()")
  const title = 'subtitle.split(" ").joinToString(" ") { capitalize(it) }'
  edit("BookCover.kt",title,"formatLabel("+title+")")
  const path = join(project,"tsconfig.json"), tsconfig = json(path)
  Object.assign(tsconfig.compilerOptions, {allowArbitraryExtensions:true,
    rootDirs:[".",".kjs/dev/kt",".kjs/current/kt",".kjs-idea/kt"]})
  writeFileSync(path,JSON.stringify(tsconfig,null,2)+"\n")
}

export function stageShelf(project, shared, files = false, direct = false) {
  const sample = join(repo,"examples/kvue-vite")
  for (const file of ["src","vendor","index.html","tsconfig.json","vite.config.ts"])
    cpSync(join(sample,file), join(project,file), {recursive:true})
  const pkg = json(join(sample,"package.json")), kotlin = json(join(sample,"kotlin.json"))
  if (shared) addShelfStdlib(project,pkg,kotlin,files)
  if (direct) addShelfImports(project,pkg)
  pkg.devDependencies.kjs = "file:" + repo
  kotlin.$schema = "./node_modules/kjs/schemas/kotlin.schema.json"
  writeFileSync(join(project,"package.json"),JSON.stringify(pkg,null,2)+"\n")
  writeFileSync(join(project,"kotlin.json"),JSON.stringify(kotlin,null,2)+"\n")
}
