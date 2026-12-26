// Compare the same shelf bundle with and without the shared JS ABI.
// A member absent from a static property search is a measurement, not a
// license to delete it: dynamic keys and another npm module can still use it.
import assert from "node:assert/strict"
import {appendFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync} from "node:fs"
import {join} from "node:path"
import {gzipSync} from "node:zlib"
import ts from "typescript"
import {build} from "vite"
import {kotlinJs} from "../tool/vite.mjs"
import {stageShelf} from "./shelf-project.mjs"

const dir=join(import.meta.dirname,"../.kjs")
mkdirSync(dir,{recursive:true})
const tmp=realpathSync(mkdtempSync(join(dir,"stdlib-members-")))
function members(code) {
  const src=ts.createSourceFile("app.mjs",code,ts.ScriptTarget.Latest,true)
  assert.equal(src.parseDiagnostics.length,0)
  const selected=new Map(["ArrayList","HashMap","Long","Regex"].map(name=>[name,[]]))
  const used=new Set()
  function visit(n) {
    if(ts.isPropertyAccessExpression(n)) used.add(n.name.text)
    if(ts.isStringLiteral(n)) used.add(n.text)
    if(ts.isClassLike(n)) {
      const name=(n.name?.text ?? n.parent?.name?.text)?.replace(/[$_]\d+$/,"")
      if(selected.has(name)) for(const m of n.members) if(m.name)
        selected.get(name).push(m.name.getText(src))
    }
    ts.forEachChild(n,visit)
  }
  visit(src)
  return Object.fromEntries([...selected].map(([name,keys])=>[name,{
    members:keys.length,noStaticReference:keys.filter(k=>!used.has(k)).length
  }]))
}
try {
  const rows=[]
  for (const mode of ["module","file"]) {
    const root=join(tmp,mode)
    stageShelf(root,{module:mode==="module"})
    // Force the paths of interest even if the shelf UI later changes.
    appendFileSync(join(root,"src/Progress.kt"),`
@OptIn(kotlin.js.ExperimentalJsExport::class)
@JsExport fun inspectPages(value:String):String {
    val pages = arrayListOf(value)
    val data = hashMapOf("page" to pages[0])
    val digits = Regex("[0-9]+").find(data.getValue("page"))?.value
    return digits?.toLongOrNull()?.toString() ?: "0"
}
`)
    appendFileSync(join(root,"src/main.ts"),'\nimport { inspectPages } from "virtual:kotlin"\ndocument.title = inspectPages(location.search)\n')
    const bundle=async minify=>{
      const result=await build({root,logLevel:"error",plugins:[kotlinJs()],build:{minify,write:false}})
      const chunks=result.output.filter(x=>x.type==="chunk")
      const entries=chunks.flatMap(c=>c.moduleIds).filter(id=>id.endsWith("/dist/stdlib.mjs"))
      assert.equal(entries.length,1)
      assert.ok(!chunks.some(c=>c.code.includes("IrLinkageError")))
      return chunks.map(x=>x.code)
    }
    const plain=await bundle(false)
    const prod=await bundle(true)
    const result={mode,bytes:prod.reduce((n,c)=>n+Buffer.byteLength(c),0),gzip:prod.reduce((n,c)=>n+gzipSync(c).length,0),
      classes:members(plain.join("\n"))}
    assert.ok(result.classes.Long.members && result.classes.Regex.members,JSON.stringify(result)+" "+plain.join("").match(/class [^\s{]+/g)?.filter(x=>/Regex|Long|HashMap|ArrayList/.test(x)))
    rows.push(result)
    console.log(JSON.stringify(result))
  }
  console.table(rows.flatMap(r=>Object.entries(r.classes).map(([name,info])=>({mode:r.mode,name,...info}))))
} finally { rmSync(tmp,{recursive:true,force:true}) }
