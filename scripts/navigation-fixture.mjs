import {mkdirSync,writeFileSync} from "node:fs"
import {join} from "node:path"
import ts from "typescript"

export function navigationFixture(dir) {
  const put=(path,value)=>{
    writeFileSync(join(dir,path),typeof value==="string"?value:JSON.stringify(value))
  }
  for (const sub of ["dist","src"]) mkdirSync(join(dir,sub),{recursive:true})
  put("package.json",{name:"catalog",version:"1.0.0",type:"module",
    exports:{".":{types:"./dist/index.d.ts",import:"./dist/index.js"}}})
  const code='// 映射 🍃\r\nexport function original(label:string):string { return label }\r\n'+
    'export interface Entry { readonly headline: string }\r\n'+
    'export function entry(): Entry { return {headline:"Reading"} }\r\n'
  put("src/author.ts",code)
  const emit=ts.transpileDeclaration(code,{fileName:"author.ts",compilerOptions:{declaration:true,declarationMap:true}})
  const map={...JSON.parse(emit.sourceMapText),sourceRoot:"../src"}
  put("dist/author.d.ts",emit.outputText)
  put("dist/author.d.ts.map",map)
  put("dist/index.d.ts",'export {original as caption} from "./author.js"\r\n'+
    'export declare function version(): string\r\n'+
    'export declare function choice(s:string): string\r\nexport declare function choice(n:number): number\r\n'+
    'export {entry as fetchEntry} from "./author.js"\r\n'+
    'export declare function details(): { readonly edition: number }\r\n')
  put("dist/index.js",'export const caption=x=>x, version=()=>"1", choice=x=>x, fetchEntry=()=>({headline:"Reading"}), details=()=>({edition:1})')
  return {code,map,put}
}
export const navigationKotlin=`package books
import npm.catalog.caption as bookTitle
import npm.catalog.version
import npm.catalog.choice
import npm.catalog.fetchEntry as loadEntry
import npm.catalog.details
import local.publication.printing

internal fun display() = bookTitle("Kotlin")
internal fun revision() = version()
internal fun selectText() = choice("sample")
internal fun headline() = listOf(loadEntry()).first().headline
internal fun revisionNumber() = details().edition
internal fun localMember() = printing().publisher
`
