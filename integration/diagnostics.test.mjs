import test from "node:test"
import assert from "node:assert/strict"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { compileProject } from "../tool/compile.mjs"

for (const version of ["2.5.0","2.4.21"]) test(`K2 ${version} retains native ranges, projection paths and both structural types`,async t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs diagnostics-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  cpSync(join(import.meta.dirname,"diagnostics"),root,{recursive:true})
  const path=join(root,"src/Use.kt")
  const config=join(root,"kotlin.json")
  writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config,"utf8")),compilerOptions:{version}}))
  const legacy=version==="2.4.21"
  // 2.4 uses the upstream ArrayList, not the native-array implementation.
  const source=readFileSync(path,"utf8")
  const original=legacy ? source.replace('arrayListOf("one")',"items()") : source
  const additions=readFileSync(join(root,"edits.txt"),"utf8").trim().split("\n")
  const text=original.replace("// edits",additions.join("\n    "))
  writeFileSync(path,text)
  await assert.rejects(compileProject(root),err=>{
    const errors=err.message.split("\n").filter(line=>line.includes("Use.kt:") && line.includes("error:"))
    assert.equal(errors.length,additions.length,err.message)
    const line=(name,token)=>{
      const row=text.split("\n").findIndex(s=>s.trim()===name)
      const col=text.split("\n")[row].lastIndexOf(token)+1
      const msg=errors.find(s=>s.includes("Use.kt:"+(row+1)+":"+col+":"))
      assert.ok(msg,name+"\n"+err.message)
      return msg
    }
    const missing=line(additions[0],"email")
    assert.match(missing,/unresolved reference 'email'.*code: String.*rank: Double.*user\.address\.postal\.email/i)
    assert.match(line(additions[1],"="),/assignment type mismatch.*Int.*String.*user\.address\.postal\.code/i)
    // Preserve where each Kotlin version reports a mismatch.
    const objects=line(additions[2],legacy?"=":"postal")
    assert.match(objects,/code: Double/)
    assert.match(objects,/active: Boolean/)
    assert.match(objects,/code: String/)
    assert.match(objects,/rank: Double/)
    assert.match(objects,/user\.address\.postal ← peer\.address\.postal/)
    assert.match(line(additions[3],legacy?"=":"rank"),/initializer type mismatch.*Boolean.*Double.*invalid ← user\.address\.postal\.rank/i)
    assert.doesNotMatch(line(additions[4],legacy?"=":"normal"),/\[/)
    assert.match(line(additions[5],"held"),/TS2345.*fixed length.*held/)
    assert.match(line(additions[6],legacy?"=":"incoming"),/zip: expected String, actual Double.*destination ← incoming/)
    assert.doesNotMatch(errors.join("\n"),/\bjsinfer\b|(?:row|lazy|decl)_[0-9a-f]+/i)
    return true
  })
  writeFileSync(path,original)
  const result=await compileProject(root)
  assert.equal((await import(result.js)).checkViews(),"firstvalid123")
})
