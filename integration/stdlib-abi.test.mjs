import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { provision } from "../lib/toolchain.js"
import { compileKotlin } from "../lib/kotlin.js"
import { requireRuntime } from "../lib/packages.js"

test("unmarked Kotlin/JS KLIBs and explicit ABI mismatches",async t=>{
  const dir=mkdtempSync(join(tmpdir(),"kjs-legacy-"))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const options={projection:false,runtime:"managed"}
  const upstream=await provision({...options,upstreamStdlib:true})
  async function legacy(name,body) {
    const src=join(dir,name+".kt"), output=join(dir,name)
    writeFileSync(src,"package "+name+"\n"+body)
    await compileKotlin([src],name,output,output,undefined,undefined,{tools:upstream,kind:"check"})
    return join(output,"klib",name+".klib")
  }
  const safe=await legacy("compatible",`
    @Suppress("NOTHING_TO_INLINE") inline fun inlined() = arrayListOf(5,6)
    fun list(): List<Int> = arrayListOf(1,2)
    fun direct() = ArrayList<Int>(16).also { it.add(20); it.add(1) }.indexOf(1)
    fun checkType(value: Any) = value is ArrayList<*> && value !is Array<*>
    fun mutate(xs:MutableList<Int>,m:MutableMap<String,Int>,s:MutableSet<Int>):List<Int> {
        xs.add(42)
        m["k"]=xs.last()
        s.add(m.getValue("k"))
        return xs
    }
    fun userList(): List<Int> = object : List<Int> by listOf(42) {}
    fun table(): MutableMap<String,Int> = linkedMapOf("k" to 42)
    fun keys(): MutableSet<String> = hashSetOf("key")
    class Child : ArrayList<Int>() {
        override fun add(element: Int) = super.add(element + 1)
        fun revision() = modCount
    }
  `)
  const risky=await legacy("previous",`
    fun base(): AbstractMutableList<Int> = arrayListOf(4)
    fun testBase(value: Any) = value is AbstractMutableList<*>
    fun mapBase(): AbstractMutableMap<String,Int> = hashMapOf()
    fun setBase(): AbstractMutableSet<Int> = linkedSetOf()
  `)
  const warnings=[]
  const logger=t.mock.method(console,"warn",message=>warnings.push(message))
  const tools=await provision({...options,moduleLibraries:[safe,risky]})
  logger.mock.restore()
  assert.equal(warnings.length,1)
  assert.match(warnings[0],/previous.*previous\.klib.*ArrayList extends AbstractMutableList/)
  assert.match(warnings[0],/HashMap extends AbstractMutableMap/)
  assert.match(warnings[0],/HashSet extends AbstractMutableSet/)
  const src=join(dir,"Test.kt")
  writeFileSync(src,`
    import compatible.*
    import previous.*
    @OptIn(kotlin.js.ExperimentalJsExport::class)
    @JsExport fun verify() {
        check(list().sum() == 3 && inlined().sum() == 11 && direct() == 1)
        check(checkType(inlined()))
        check(table()["k"] == 42 && table().asDynamic().get("k")==42)
        check("key" in keys() && keys().asDynamic().has("key")==true)
        val shared = arrayListOf(7)
        val m = mutableMapOf<String,Int>()
        val s = mutableSetOf<Int>()
        check(mutate(shared,m,s)===shared)
        check(shared.asDynamic().length==2 && m.asDynamic().get("k")==42 && s.asDynamic().has(42)==true)
        val user=userList()
        check(user.single()==42 && !(js("Array.isArray(user)") as Boolean))
        val c = Child()
        c.add(9)
        check(c.single() == 10 && c.revision() == 1)
        check(!testBase(base()))
    }
  `)
  const out=join(dir,"linked")
  await compileKotlin([src],"use",dir,out,undefined,undefined,{tools,kind:"library"})
  const module=await import(pathToFileURL(join(out,"use.mjs")))
  module.verify()
  requireRuntime(risky,"kjs-js-array-v1")
  await assert.rejects(provision({...options,moduleLibraries:[risky]}),/previous.*kjs-js-array-v1.*kjs-js-collections-v2/)
  await assert.rejects(provision({...options,upstreamStdlib:true,moduleLibraries:[join(out,"use.klib")]}),/use.*kjs-js-collections-v2.*kotlin-js-2.5.0/)
})
