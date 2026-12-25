import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { build } from "vite"
import { compileProject } from "../tool/compile.mjs"
import { kotlinJs } from "../tool/vite.mjs"

test("tsconfig and Vite agree on aliases and reject a conflicting resolver at the Kotlin import",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-paths-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(name,content)=>writeFileSync(join(root,name),typeof content==="string"?content:JSON.stringify(content))
  mkdirSync(join(root,"src"))
  mkdirSync(join(root,"src/other"))
  put("package.json",{name:"paths",type:"module"})
  put("kotlin.json",{name:"paths",platform:["kotlin","es"],typescript:{fallback:"error"},output:{type:"library",dir:"dist"}})
  put("tsconfig.json",{compilerOptions:{paths:{"@/*":["./src/*"]}},include:["src/**/*.ts"]})
  put("src/model.ts",'export interface Item {label:string}\nexport default function item():Item {return {label:"ok"}}')
  put("src/other/model.ts",'export default function item() { return 3 }')
  put("src/Use.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import \`@/model\`.default as load
import \`@/model\`.Item
@JsExport fun read():String {
    val item:Item = load()
    return item.label
}`)
  const result=await compileProject(root)
  assert.equal((await import(pathToFileURL(result.js))).read(),"ok")
  put("src/entry.js",'import {read} from "virtual:kotlin"; export const text=read()')
  const bundle=dir=>build({root,configFile:false,logLevel:"error",plugins:[kotlinJs()],
    resolve:{alias:{"@":join(root,dir)}},build:{lib:{entry:join(root,"src/entry.js"),formats:["es"],fileName:"client"},
      write:false,minify:false}})
  async function execute(){
    const output=await bundle("src")
    const code=(Array.isArray(output)?output[0]:output).output.find(c=>c.type==="chunk" && c.isEntry).code
    const loaded=await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"))
    assert.equal(loaded.text,"ok")
  }
  await execute()
  await assert.rejects(bundle("src/other"),/Use.kt:2:\d+: error: Conflicting module.*Vite.*tsconfig/)
  rmSync(join(root,"tsconfig.json"))
  await execute()
})
