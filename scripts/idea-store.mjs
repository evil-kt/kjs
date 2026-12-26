// A second, isolated producer for the IDEA integration test. Only its
// manifest and KLIB survive. No source roots overlap the main application.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { compileProject } from "../tool/compile.mjs"

export async function stageStoreLibrary(project, sample) {
  const root=mkdtempSync(join(project,"../archive-producer-"))
  const lib=join(project,"vendor/archive")
  try {
    mkdirSync(join(root,"src"))
    mkdirSync(lib,{recursive:true})
    writeFileSync(join(root,"package.json"),'{"name":"archive","private":true,"type":"module"}')
    writeFileSync(join(root,"kotlin.json"),JSON.stringify({name:"archive",platform:["kotlin","es"],
      typescript:{fallback:"error"},compilerOptions:{freeCompilerArgs:["-Xklib-relative-path-base="+root]},output:{type:"klib"}}))
    writeFileSync(join(root,"src/archive.ts"),`
      export interface Entry { readonly id:number; label:string }
      export interface Page<T> { value:T }
      export interface Node { readonly id:number; name:string; readonly child:Node; greet(text:string):string }
      export function tree():Node { return {id:1,name:"root",get child(){return this},greet(t){return t+this.name}} }
      export class Index<T extends object> {
        constructor(private item:T) {}
        get<K extends keyof T>(key:K):T[K] {return this.item[key]}
      }
      export function pair(): Page<Entry> {return {value:{id:2,label:"archive"}}}
    `)
    writeFileSync(join(root,"src/Archive.kt"),`
      package archive
      import local.archive.*
      fun typedPage(): Page<Entry> = pair()
      fun typedIndex(): Index<Entry> = Index(pair().value)
      fun indexFactory() = Index
      class ArchiveService { val state = tree() }
    `)
    const result=await compileProject(root)
    copyFileSync(result.klib,join(lib,"archive.klib"))
    writeFileSync(join(lib,"package.json"),JSON.stringify({name:"archive",version:"1.0.0",private:true,
      kjs:{format:1,kotlin:"2.5.0",requires:["kotlin"],libraries:["./archive.klib"]}}))
  } finally {rmSync(root,{recursive:true,force:true})}
  sample.devDependencies.archive="file:./vendor/archive"
  writeFileSync(join(project,"src/ArchiveUse.kt"),`package archive.test
import archive.*

fun verify(): String {
    val state = ArchiveService().state
    val greeting: String = state.child.greet(state.name)
    val row = typedPage().value
    val index = typedIndex()
    val name: String = index.get("label")
    val code: Double = indexFactory()(row).get("id")
    row.label = name
    return row.label + code
}
`)
}
