// Build an unpublished second CLI with a deliberately different language rule.
// Both projects have byte-identical Kotlin inputs, TypeScript bridge and IDE ZIP.
import assert from "node:assert/strict"
import {execFileSync,spawnSync} from "node:child_process"
import {mkdirSync, readFileSync, rmSync, writeFileSync} from "node:fs"
import {basename, join, resolve} from "node:path"
import {extract} from "tar"
import {unzipSync,zipSync} from "fflate"
import {buildLanguage, languageJar, verifyLanguage} from "./language-runtime.mjs"

const read = path => readFileSync(path,"utf8")
const json = (path,data) => writeFileSync(path,JSON.stringify(data,null,2)+"\n")
const npm = (cwd,...args) => execFileSync("npm",args,{cwd,encoding:"utf8",env:{
  ...process.env, NODE_PATH:"",npm_config_fund:"false",npm_config_audit:"false"
}}).trim()

export async function stageLanguageProjects(temp,archive) {
  const source=join(temp,"variant")
  mkdirSync(source)
  await extract({file:resolve(archive),cwd:source,strip:1,strict:true})
  const manifest=join(source,"package.json")
  const pkg=JSON.parse(read(manifest))
  const original=verifyLanguage(readFileSync(join(source,languageJar)),pkg)
  pkg.version+="-language-test.1"
  json(manifest,pkg)
  const path=join(source,"compiler/fir/TypeProjection.kt")
  const before=read(path)
  const after=before.replace("val fields = row.parts.sortedBy",
    'val fields = row.parts.filterNot { it.text.startsWith("_") }.sortedBy')
  assert.notEqual(before,after,"Language probe must change a real projection rule")
  writeFileSync(path,after)
  await buildLanguage(source)
  const changed=verifyLanguage(readFileSync(join(source,languageJar)),pkg)
  assert.notEqual(changed.source,original.source)
  // Same package version, different engine bytes. Exercise local development
  // and file: installs even when neither path nor version changed.
  const files=unzipSync(readFileSync(join(source,languageJar)))
  files["META-INF/kjs-language.json"]=Buffer.from(JSON.stringify({...changed,version:original.version}))
  writeFileSync(join(temp,"replacement.jar"),zipSync(files))
  delete files["dev/kjs/query/LocalCalls.class"]
  writeFileSync(join(temp,"incomplete.jar"),zipSync(files))
  const variant=join(temp,npm(source,"pack","--silent","--ignore-scripts","--pack-destination",temp))
  for(const [name,file] of [["shelf-language-a",archive],["shelf-language-b",variant]]) {
    const root=join(temp,name)
    mkdirSync(join(root,"src"),{recursive:true})
    json(join(root,"package.json"),{name,private:true,type:"module",devDependencies:{"@evil-kt/kjs":"file:"+resolve(file)}})
    // Use the same upstream stdlib in both projects. The fixture version has
    // no published native stdlib, so don't fetch or re-label a runtime.
    json(join(root,"kotlin.json"),{name:"books",platform:["kotlin","es"],
      compilerOptions:{version:"2.4.21"},output:{type:"check"},typescript:{fallback:"error"}})
    json(join(root,"tsconfig.json"),{compilerOptions:{strict:true,noEmit:true}})
    const sourceFile=join(root,"src/Book.kt")
    const program=`package shelf
import dev.kjs.jsObject
fun probe() {
    val book = jsObject("title" to "Kotlin", "_draft" to true)
    val label = book.title
}
`
    npm(root,"install","--ignore-scripts","--package-lock=false")
    const installed=join(root,"node_modules",pkg.name)
    verifyLanguage(readFileSync(join(installed,languageJar)),JSON.parse(read(join(installed,"package.json"))))
    // Prove that the corresponding CLI, not just the test oracle, sees the
    // same difference. Open both IDE projects without a working build cache.
    writeFileSync(sourceFile,program.replace("book.title","book._draft"))
    const check=spawnSync(process.execPath,[join(installed,"bin/kjs.mjs"),"check","--force"],
      {cwd:root,encoding:"utf8",env:{...process.env,NODE_PATH:""}})
    if (check.error) throw check.error
    const output=check.stdout+check.stderr
    if (file===variant) {
      assert.notEqual(check.status,0,output)
      assert.match(output,/unresolved reference '_draft'/i)
    } else assert.equal(check.status,0,output)
    rmSync(join(root,".kjs"),{recursive:true,force:true})
    writeFileSync(sourceFile,program)
    console.log("[language]",basename(root),basename(file),"CLI _draft:",file===variant?"rejected":"accepted")
  }
  return join(temp,"shelf-language-a")
}
