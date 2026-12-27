import test from "node:test"
import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from "node:fs"
import {join,dirname} from "node:path"
import {tmpdir} from "node:os"
import {fileURLToPath} from "node:url"
import {compileKotlin} from "../lib/kotlin.js"
import {provision} from "../lib/toolchain.js"
import {developmentSession} from "../tool/index.mjs"

test("only changing a KLIB accessor invalidates its resident recipe and failure preserves the last JS", {timeout:240000},async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-abi-body-")))
  const app=join(root,"app")
  const put=(name,content)=>{
    const path=join(root,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,typeof content==="string"?content:JSON.stringify(content))
    return path
  }
  const tools=await provision({projection:false,upstreamStdlib:true})
  const compile=async (name,file,libs=[],freeCompilerArgs=[])=>{
    const dir=join(root,name)
    await compileKotlin([file],name,dir,dir,undefined,undefined,{tools:{...tools,compilerOptions:{freeCompilerArgs}},libraries:libs,kind:"check"})
    return join(dir,"klib",name+".klib")
  }
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const annotations=await compile("markers",fileURLToPath(new URL("../tool/annotations/Annotations.kt",import.meta.url)),
    [],["-Xir-module-name=dev.kjs:kjs-annotations"])
  put("app/package.json",{name:"reader",type:"module",dependencies:{cells:"1.0.0"}})
  put("app/kotlin.json",{platform:"browser",name:"reader"})
  put("app/node_modules/cells/package.json",{name:"cells",version:"1.0.0",kjs:{format:1,libraries:["./klib"]}})
  const lib=join(app,"node_modules/cells/klib/cells.klib")
  mkdirSync(dirname(lib),{recursive:true})
  async function update(field,invalid=false) {
    const file=put("Cells.kt",`package cells
external interface PairValue { val first:Int; val other:Int }
@dev.kjs.KjsInline class Cell(val raw:PairValue) {
    ${invalid?"val count=1":""}
    val current:Int get() = raw.${field}
}
`)
    copyFileSync(await compile("cells",file,[annotations]),lib)
  }
  const source=put("app/src/Main.kt",`package use
import cells.*
fun read(input:dynamic) = Cell(input.unsafeCast<PairValue>()).current + 0
`)
  const session=developmentSession(app)
  const js=join(app,".kjs/dev/kotlin_reader/use/Main.export.mjs")
  const result=()=>execFileSync(process.execPath,["--input-type=module","-e",
    'import {read} from "./.kjs/dev/kotlin_reader/use/Main.export.mjs";console.log(read({first:1,other:7}))'],
    {cwd:app,encoding:"utf8"}).trim()
  const stamp=()=>readFileSync(join(app,".kjs/dev/key"),"utf8")
  try {
    await update("first")
    await session.build()
    assert.equal(result(),"1")
    writeFileSync(source,readFileSync(source,"utf8").replace("+ 0","+ 1"))
    assert.equal((await session.build()).stats.backend,"resident")
    assert.equal(result(),"2")
    const old=stamp()
    await update("other")
    await session.build()
    assert.notEqual(stamp(),old)
    assert.equal(result(),"8")
    const valid=stamp()
    const declaration=readFileSync(js.replace(/\.mjs$/,".d.mts"),"utf8")
    await update("other",true)
    await assert.rejects(session.build(),/single immutable carrier/)
    assert.equal(stamp(),valid)
    assert.equal(result(),"8")
    await update("other")
    await session.build()
    assert.equal(result(),"8")
    await session.build({force:true})
    assert.equal(result(),"8")
    assert.equal(readFileSync(js.replace(/\.mjs$/,".d.mts"),"utf8"),declaration)
    await update("first")
    await session.build()
    assert.equal(result(),"2")
  }finally{await session.close()}
})
