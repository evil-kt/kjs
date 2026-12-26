import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { dependencyAdvice } from "../tool/dependency-advice.mjs"
import { projectAt,importSources } from "../tool/project.mjs"

test("missing imports use the project's manager and never install on inspection",t=>{
  const root=mkdtempSync(join(tmpdir(),"kjs-advice-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const pkg=join(root,"package.json")
  mkdirSync(join(root,"src"))
  writeFileSync(join(root,"src/Book.kt"),"import npm.`@demo`.books.title")
  writeFileSync(join(root,"kotlin.json"),JSON.stringify({name:"web",platform:"browser"}))
  for(const id of ["npm","pnpm","yarn","bun","deno"]) {
    const manifest=JSON.stringify({name:"test",packageManager:id+"@1.0.0"})
    writeFileSync(pkg,manifest)
    const p=projectAt(root)
    importSources(p,{idea:true})
    const [hint]=p.imports.advice
    assert.equal(hint.command,id==="npm" ? "npm install @demo/books" :
      id==="deno" ? "deno add npm:@demo/books" : id+" add @demo/books")
    assert.match(hint.message,/web.*Book.kt:1:.*Declare @demo\/books/)
    assert.equal(readFileSync(pkg,"utf8"),manifest)
    assert.ok(!existsSync(join(root,"node_modules")))
    writeFileSync(pkg,JSON.stringify({...JSON.parse(manifest),dependencies:{"@demo/books":"1.0.0"}}))
    assert.throws(()=>projectAt(root),error=>{
      const advice=dependencyAdvice(root,error)
      assert.equal(advice.command,id+" install")
      assert.equal(advice.environment,"web")
      assert.ok(!existsSync(join(root,"node_modules")))
      return true
    })
  }
  const error=Error("Missing or invalid cached npm package @evil-kt/stdlib@0.0.1-2.5.0 (missing). Run kjs setup online.")
  assert.equal(dependencyAdvice(root,error,"web").command,"kjs setup --env web")
})
