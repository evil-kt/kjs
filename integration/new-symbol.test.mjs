import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {mkdirSync,mkdtempSync,realpathSync,statSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import test from "node:test"
import {developmentSession} from "../tool/index.mjs"

test("first reference to takeLast, subsequent edits and undo", {timeout:260000},async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-new-symbol-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const put=(path,text)=>writeFileSync(join(root,path),text)
  mkdirSync(join(root,"src"))
  put("package.json",JSON.stringify({name:"symbols",private:true,type:"module"}))
  put("kotlin.json",JSON.stringify({name:"symbols",platform:"browser"}))
  put("src/Other.kt","package sample\nfun other() = 3")
  const session=developmentSession(root)
  try {
    const edits=[
      ['value+"!"','12345678!'],['value+"?"','12345678?'],
      ["value.takeLast(5)","45678"],["value.takeLast(3)","678"],
      ['value+"?"','12345678?'],["value.takeLast(5)","45678"],
      ["value.let { it.takeLast(2) }","78"]
    ]
    const other=()=>statSync(join(root,".kjs/dev/kotlin_symbols/sample/Other.mjs"),{bigint:true}).mtimeNs
    let original
    for(const [i,[body,expected]] of edits.entries()){
      put("src/Title.kt","package sample\nfun label(value:String):String = "+body)
      const result=await session.build()
      if (!i) original=other()
      else {
        const {stats}=result
        assert.equal(result.graph,undefined)
        assert.deepEqual(stats.files,["Title.kt"])
        assert.equal(stats.mode,"incremental")
        assert.equal(other(),original)
        assert.ok(result.changedModules.some(p=>p.endsWith("/Title.mjs")))
        assert.ok(result.changedModules.every(p=>p.endsWith("/Title.mjs")||p.endsWith("/symbols.mjs")))
        if (i===2) {
          assert.equal(stats.backend,"rebase")
          assert.equal(stats.fir,"archive")
          assert.match(stats.reason,/Missing external symbol kotlin.text\/takeLast/)
        } else if(i<6) {
          assert.equal(stats.backend,"resident")
          assert.equal(stats.fir,"resident")
        }
      }
      const actual=execFileSync(process.execPath,["--input-type=module","-e",
        'import {label} from "./.kjs/dev/kotlin_symbols/sample/Title.export.mjs";console.log(label("12345678"))'
      ],{cwd:root,encoding:"utf8"}).trim()
      assert.equal(actual,expected)
    }
  } finally {await session.close()}
})
