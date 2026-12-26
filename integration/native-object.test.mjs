import { linkedOutput } from "./linked-output.mjs"
import assert from "node:assert/strict"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { extract } from "tar"
import { compileProject } from "../tool/compile.mjs"

test("source property names, descriptors, aliasing and Kotlin data class behavior",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-objects-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const name="@evil-kt/stdlib"
  const json=(key,value)=>writeFileSync(join(root,key+".json"),JSON.stringify(value))
  const dir=join(root,"node_modules",name)
  mkdirSync(dir,{recursive:true})
  await extract({file:join(import.meta.dirname,"../examples/klib/consumer/vendor/evil-kt-stdlib-0.0.1-2.5.0.tgz"),cwd:dir,strip:1})
  const src=join(root,"src/Objects.kt")
  mkdirSync(join(root,"src"))
  copyFileSync(join(import.meta.dirname,"native/Objects.kt"),src)
  json("package",{name:"props",dependencies:{[name]:"0.0.1-2.5.0"}})
  for (const [target,shared] of [["es2015",false],["es2015",true],["es2020",false]]) {
    await t.test(target+(shared?" module":" per-file"),async()=>{
      json("kotlin",{name:"props",platform:"kotlin",compilerOptions:{target,freeCompilerArgs:shared?["-Xir-per-module"]:[]},output:{type:"library"}})
      const {js,types}=await compileProject(root)
      const m=await import(pathToFileURL(js).href+"?target="+target+"&shared="+shared)
      const dts=linkedOutput(types)
      assert.match(dts,/\blabel\b/)
      assert.match(dts,/export declare class LocalBook/)
      assert.match(dts,/export declare class ShelfItem/)
      assert.equal(new m.LocalBook(1,"JS","123").title,"JS")
      assert.equal(new m.ShelfItem("item").name,"item")
      const exposed=new m.PublicRow("hello",1)
      assert.equal(exposed.label,"hello")
      assert.equal(exposed.name,undefined)
      const book=m.createBook()
      assert.equal(book.title,"Kotlin")
      assert.equal(book.isbn,"123")
      assert.equal(book.code,undefined)
      assert.equal(book.display,"Kotlin / 123")
      assert.equal(Object.hasOwn(book,"display"),false)
      assert.deepEqual(Object.keys(book),["id","title","isbn"])
      assert.throws(()=>{book.id=2},TypeError)
      book.title="JS"
      assert.ok(m.verifyBook(book))
      assert.equal(m.verifyBook(JSON.parse(JSON.stringify(book))),false)
      assert.deepEqual({...book},{id:1,title:"JS",isbn:"123"})
      const item=m.createItem()
      item.name="change"
      item.rank=3
      assert.equal(item.delayed,"change:6")
      assert.equal(m.updateItem(item),"6:1:change")
      assert.throws(()=>{item.saved="new"},TypeError)
      assert.equal(item.format("abc"),"abc")
      assert.equal(item.formatInt(7),"7")
      assert.equal(JSON.stringify(item),'{"name":"change"}')
      const child=m.createChild()
      assert.equal(child.title,"child")
      child.title="new"
      assert.equal(m.readChild(child),"new")
      const aliased=m.createAliased()
      assert.equal(aliased.text,undefined)
      assert.equal(aliased.visible,"before")
      aliased.visible="after"
      assert.equal(m.readAliased(aliased),"after")
      aliased.rank=5
      assert.equal(aliased.changes,1)
      assert.throws(()=>{aliased.changes=3},TypeError)
      assert.deepEqual(Object.keys(aliased),[])
      const secondary=m.createSecondary()
      assert.deepEqual({...secondary},{id:42,name:"first"})
      assert.throws(()=>{secondary.id=1},TypeError)
      assert.equal(m.createId().id,7)
    })
  }
  writeFileSync(src,'data class Bad(val id: Int, @JsName("id") val alias: Int)')
  await assert.rejects(compileProject(root),/JS property 'id' conflicts between 'id' and 'alias'/)
})
