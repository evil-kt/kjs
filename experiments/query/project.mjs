import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dirname,"../..")
const sample = join(root,"examples/kvue-vite")
const read = file => JSON.parse(readFileSync(file,"utf8"))
const write = (file,data) => writeFileSync(file, JSON.stringify(data,null,2)+"\n")

export function prepareQuery(project, directory) {
  const src = join(project,"src"), vendor = join(project,"vendor")
  mkdirSync(src,{recursive:true})
  mkdirSync(vendor,{recursive:true})
  const tool = execFileSync("npm",["pack","--silent","--pack-destination",vendor],{cwd:root,encoding:"utf8"}).trim()
  const { dependencies } = read(join(sample,"package.json"))
  if (directory) {
    cpSync(join(sample,"vendor"),vendor,{recursive:true})
    cpSync(join(root,"experiments/kvue/src/Directory.kt"),join(src,"Directory.kt"))
  } else delete dependencies["@icecreamqaq/kvue"]
  cpSync(join(import.meta.dirname,"db.ts"),join(src,"db.ts"))
  cpSync(join(import.meta.dirname,"demo/src/Query.kt"),join(src,"Query.kt"))
  const name = directory ? "directory" : "query"
  write(join(project,"package.json"),{name,private:true,type:"module",dependencies,devDependencies:{"@evil-kt/kjs":"file:./vendor/"+tool}})
  write(join(project,"kotlin.json"),{name,platform:"browser",typescript:{api:"src/db.ts",npm:read(join(import.meta.dirname,"npm.json"))}})
  execFileSync("npm",["install","--ignore-scripts","--no-audit","--no-fund"],{cwd:project,stdio:"inherit"})
}
