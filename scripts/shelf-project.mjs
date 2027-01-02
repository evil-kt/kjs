import { execFileSync } from "node:child_process"
import { cpSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

const repo = resolve(import.meta.dirname, "..")
const json = path => JSON.parse(readFileSync(path,"utf8"))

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

export function installShelf(root) {
  const cli=process.platform==="win32" ? process.env.npm_execpath ??
    join(dirname(process.execPath),"node_modules/npm/bin/npm-cli.js") : undefined
  const args=["install","--ignore-scripts","--include=dev","--no-fund","--no-audit"]
  execFileSync(cli ? process.execPath : "npm",cli ? [cli,...args] : args,{cwd:root})
}

export function stageShelf(project, options = {}) {
  // The published IDEA overlay starter still calls the positional form.
  const {module=false,direct=false}=typeof options==="boolean" ? {direct:options} : options
  const sample = join(repo,"examples/kvue-vite")
  for (const file of ["src","vendor","index.html","tsconfig.json","vite.config.ts"])
    cpSync(join(sample,file), join(project,file), {recursive:true})
  const pkg = json(join(sample,"package.json")), kotlin = json(join(sample,"kotlin.json"))
  if (module) kotlin.compilerOptions={...kotlin.compilerOptions,freeCompilerArgs:["-Xir-per-module"]}
  if (direct) addShelfImports(project,pkg)
  if (process.env.KJS_TEST_CLI_ARCHIVE) {
    cpSync(resolve(process.env.KJS_TEST_CLI_ARCHIVE),join(project,"vendor/kjs.tgz"))
    pkg.devDependencies["@evil-kt/kjs"]="file:./vendor/kjs.tgz"
  } else pkg.devDependencies["@evil-kt/kjs"] = "file:" + repo
  kotlin.$schema = "./node_modules/@evil-kt/kjs/schemas/kotlin.schema.json"
  writeFileSync(join(project,"package.json"),JSON.stringify(pkg,null,2)+"\n")
  writeFileSync(join(project,"kotlin.json"),JSON.stringify(kotlin,null,2)+"\n")
}
