import assert from "node:assert/strict"
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs"
import {dirname,join} from "node:path"
import {pathToFileURL} from "node:url"
import test from "node:test"
import {compileProject} from "../tool/compile.mjs"
import {structuralInputs} from "../scripts/structural-input-fixture.mjs"

test("Kotlin carriers, widened objects and external records retain checked fields",async t=>{
  const base=join(import.meta.dirname,"../.kjs")
  mkdirSync(base,{recursive:true})
  const root=mkdtempSync(join(base,"typed-cells-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(name,body)=>{
    const file=join(root,name)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof body==="string"?body:JSON.stringify(body))
  }
  put("package.json",{name:"input-test",type:"module",dependencies:{"typed-cells":"1"}})
  put("kotlin.json",{name:"cells",platform:["kotlin","es"],output:{type:"library",dir:"dist"}})
  const src=structuralInputs(put)
  put("src/Test.kt",src)
  await compileProject(root)
  const app=await import(pathToFileURL(join(root,"dist/cells.mjs")))
  assert.equal(app.checkCells(),25)
  const factory=app.callbackNodes()
  assert.equal(factory.label,"ready")
  assert.equal(factory.render(),factory.setup(1)()[0])
  const wrong=src.replace("val first:ForeignNode=factory.render()","val first:DifferentNode=factory.render()")
    .replace("val label:String=factory.label","val label:String=factory.missing")
    .replace("factory.setup(1)()", 'factory.setup("bad")()')
  put("src/Test.kt",wrong)
  await assert.rejects(compileProject(root),error=>{
    for(const part of [/DifferentNode/,/unresolved reference 'missing'/i,/expected.*Int|Int.*expected/i])
      assert.match(error.message,part)
    return true
  })
  const cases=[
    ["val cell=wrap(listOf(1,2))","val cell=badBox(listOf(1,2))",/structural|constraint/],
    ["cell.value=listOf(3,4)",'cell.value=listOf("oops")',/mismatch|expected/i],
    ["view.child=replacement","view.child=replacement.unsafeCast<Wrong>()",/TS2322|mismatch/],
    ["val value:Int = view.child.count","val value:Int = view.child.noSuch",/noSuch/],
    ["val snapshot=frozen(original)","val snapshot=frozen(original); snapshot.child=replacement",/reassigned|immutable|read.only/i],
    ["val widened=record", "needsId(original); val widened=record",/id|constraint|TS2345/i],
    ["val widened=record", "record(4); val widened=record",/object|TS2345|TS2344/i]
  ]
  const bad=src+cases.map(([from,to],i)=>"\n"+src.slice(src.indexOf("@JsExport fun checkCells")).replace("checkCells","bad"+i).replace(from,to)).join("")
  put("src/Test.kt",bad)
  await assert.rejects(compileProject(root),error=>{
    for(const [,to,pattern] of cases) {
      const line=bad.slice(0,bad.indexOf(to)).split("\n").length
      assert.ok(error.message.split("\n").some(row=>row.includes("Test.kt:"+line+":")&&pattern.test(row)),error.message)
    }
    return true
  })
})
