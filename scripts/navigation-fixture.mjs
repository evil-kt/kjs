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
  const code='// 映射 🍃\r\nexport function original(label:string):string { return label }\r\n'
  put("src/author.ts",code)
  const emit=ts.transpileDeclaration(code,{fileName:"author.ts",compilerOptions:{declaration:true,declarationMap:true}})
  const map={...JSON.parse(emit.sourceMapText),sourceRoot:"../src"}
  put("dist/author.d.ts",emit.outputText)
  put("dist/author.d.ts.map",map)
  put("dist/index.d.ts",'export {original as caption} from "./author.js"\r\n'+
    'export declare function version(): string\r\n'+
    'export declare function choice(s:string): string\r\nexport declare function choice(n:number): number\r\n')
  put("dist/index.js",'export const caption=x=>x, version=()=>"1", choice=x=>x')
  return {code,map,put}
}
export const navigationKotlin=`package books
import npm.catalog.caption as bookTitle
import npm.catalog.version
import npm.catalog.choice

internal fun display() = bookTitle("Kotlin")
internal fun revision() = version()
internal fun selectText() = choice("sample")
`
