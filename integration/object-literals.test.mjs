import assert from "node:assert/strict"
import {mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync} from "node:fs"
import {SourceMap} from "node:module"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
import test from "node:test"
import {compileProject} from "../tool/compile.mjs"
import {developmentSession} from "../tool/index.mjs"

const read=file=>readFileSync(file,"utf8")
const kotlin=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package sample
import dev.kjs.jsObject
private var trace = ""
private fun mark(v:String):String { trace+=v; return v }
private fun stop():String = error("stop")
private fun __kjsObject0() = "ordinary"
@JsExport fun order() = trace
@JsExport fun literal():dynamic = jsObject(
    "title" to mark("first"),
    "title" to mark("second"),
    "nested" to jsObject("x" to __kjsObject0())
)
@JsExport fun interrupted():dynamic = jsObject("a" to mark("a"), "b" to stop(), "c" to mark("c"))
@JsExport fun special():dynamic = jsObject("__proto__" to 1, "constructor" to 2, "__proto__" to 3)
@JsExport fun computed(k:String):dynamic = jsObject(k to "ok")
@JsExport fun quoted():dynamic = jsObject("a'\\\"\\n\\\\b" to "ok", "💡" to 2)
@JsExport fun unrelated() = other.jsObjectData("x", "ok")
`

test("object templates keep argument order, literal keys, source locations and HMR",async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),"kjs-objects-")))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(join(root,"src"))
  writeFileSync(join(root,"package.json"),JSON.stringify({name:"objects",type:"module"}))
  // Non-identifier keys exercise JS object construction outside the set of
  // names Kotlin can project as properties. Typed cases live in interop.test.
  writeFileSync(join(root,"kotlin.json"),JSON.stringify({name:"objects",platform:"browser",
    typescript:{fallback:"dynamic"},compilerOptions:{sourceMap:true},output:{type:"library"}}))
  writeFileSync(join(root,"src/Other.kt"),'package other\ninternal fun jsObjectData(k:String,v:String) = k + v')
  const file=join(root,"src/Objects.kt")
  writeFileSync(file,kotlin)
  const result=await compileProject(root)
  const api=await import(pathToFileURL(result.js))
  const value=api.literal()
  assert.equal(Object.getPrototypeOf(value),null)
  assert.equal(Object.getPrototypeOf(value.nested),null)
  assert.deepEqual(Object.keys(value),["title","nested"])
  assert.equal(value.title,"second")
  assert.equal(value.nested.x,"ordinary")
  assert.equal(api.order(),"firstsecond")
  assert.throws(()=>api.interrupted(),/stop/)
  assert.equal(api.order(),"firstseconda")
  assert.equal(api.unrelated(),"xok")
  for (const obj of [api.special(),api.computed("__proto__")]) {
    assert.equal(Object.getPrototypeOf(obj),null)
    assert(Object.hasOwn(obj,"__proto__"))
  }
  assert.equal(api.special().__proto__,3)
  assert.equal(api.special().constructor,2)
  assert.equal(api.computed("__proto__").__proto__,"ok")
  assert.equal(api.quoted()["a'\"\n\\b"],"ok")
  assert.equal(api.quoted()["💡"],2)
  assert.equal(api.computed("constructor").constructor,"ok")
  const part=base=>join(root,".kjs",base,"kotlin_objects/sample/Objects.mjs")
  const code=read(part("current"))
  assert.match(code,/return \{__proto__: null, title:/)
  const map=new SourceMap(JSON.parse(read(part("current")+".map")))
  const lines=code.split("\n")
  const line=lines.findIndex(l=>l.includes("mark('first')"))
  assert.ok(line>=0)
  const location=map.findEntry(line,lines[line].indexOf("mark("))
  assert.match(location.originalSource,/Objects\.kt$/)
  assert.equal(location.originalLine,kotlin.split("\n").findIndex(l=>l.includes('mark("first")')))
  const session=developmentSession(root)
  t.after(()=>session.close())
  await session.build({})
  writeFileSync(file,kotlin.replaceAll('"title" to','"caption" to'))
  const change=await session.build({})
  assert.deepEqual(change.stats.files,["Objects.kt"])
  assert.equal(change.stats.backend,"resident")
  assert.match(read(part("dev")),/return \{__proto__: null, caption:/)
})
