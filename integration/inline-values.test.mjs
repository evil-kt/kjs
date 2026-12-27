import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {delimiter, join} from "node:path"
import {pathToFileURL} from "node:url"
import test from "node:test"
import {provision} from "../lib/toolchain.js"
import {compileKotlin} from "../lib/kotlin.js"

test("@KjsInline on an upstream KLIB changes only the kjs link", {timeout:180000}, async t => {
  const dir=realpathSync(mkdtempSync(join(tmpdir(),"kjs-inline-")))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const tools=await provision({projection:false,upstreamStdlib:true})
  const compile = async (name, text, libraries=[], kind="check") => {
    const src=join(dir,name+".kt"), work=join(dir,name)
    writeFileSync(src,text)
    await compileKotlin([src],name,work,join(work,"out"),undefined,undefined,{tools,libraries,kind})
    return join(work,"klib",name+".klib")
  }
  const markers=await compile("annotations",readFileSync(new URL("../tool/annotations/Annotations.kt",import.meta.url),"utf8"))
  const prefix=`package upstream
import dev.kjs.KjsInline
external interface Carrier<T> { var data: T }
`
  const lib=await compile("upstream",prefix+`
@KjsInline
class Cell<T>(val raw: Carrier<T>) {
    var value: T
        get() = raw.data
        set(input) { raw.data = input }
    operator fun getValue(owner: Any?, key: kotlin.reflect.KProperty<*>): T = value
    operator fun setValue(owner: Any?, key: kotlin.reflect.KProperty<*>, input: T) { value = input }
}
fun <T> factory(value: Carrier<T>) = Cell(value)
fun inc(cell: Cell<Int>) { cell.value++ }

// The same hierarchy can contain both native values and real Kotlin instances.
var boxes = 0
@KjsInline(boxedInit = true)
abstract class Shared<T>(val raw: Carrier<T>) {
    init { boxes++ }
    open val value: T get() = raw.data
    operator fun getValue(owner: Any?, key: kotlin.reflect.KProperty<*>): T = value
}
@KjsInline class Direct<T>(raw: Carrier<T>) : Shared<T>(raw) {
    override val value: T get() = super.value
}
class Adjusted(raw: Carrier<Int>, val offset: Int) : Shared<Int>(raw) {
    override val value: Int get() = super.value + offset
}
fun <T> read(shared: Shared<T>) = shared.value
`,[markers])
  const before=readFileSync(lib)
  rmSync(join(dir,"upstream.kt"))
  const source=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package consumer
import upstream.*
private fun <T> pass(x: T) = x
@JsExport fun probe(input: dynamic): dynamic {
    val handle = pass(factory(input.unsafeCast<Carrier<Int>>()))
    val stored = listOf(handle).single()
    check(handle === stored)
    var current by stored
    var calls = 0
    fun select(): Cell<Int> { calls++; return stored }
    inc(handle)
    select().value++
    current++
    check(calls == 1 && current == 4)
    return handle
}
@JsExport fun mixed(input: dynamic): dynamic {
    val raw = input.unsafeCast<Carrier<Int>>()
    val direct = pass(Direct(raw))
    val boxed = Adjusted(raw, 10)
    val first by direct
    val second by boxed
    check(first == 4 && second == 14)
    check(read(direct) == first && read(boxed) == second)
    return direct
}
@JsExport fun constructedBoxes(): Int = boxes
`
  const main=await compile("consumer",source,[markers,lib])
  const stock=join(dir,"stock")
  const options=["-target","es2015","-module-kind","es","-ir-output-name","stock","-ir-output-dir",stock,
    "-libraries",[tools.stdlib,markers,lib].join(delimiter),"-Xir-produce-js","-Xinclude="+main]
  execFileSync(tools.java,["-cp",tools.compiler.join(delimiter),"org.jetbrains.kotlin.cli.js.K2JSCompiler",...options])
  const original=await import(pathToFileURL(join(stock,"stock.mjs")))
  const a={data:1}
  assert.notEqual(original.probe(a),a)
  assert.equal(a.data,4)
  assert.notEqual(original.mixed(a),a)
  assert.equal(original.constructedBoxes(),2)
  await compile("linked",source,[markers,lib],"application")
  const out=join(dir,"linked/out/linked.mjs")
  const js=readFileSync(out,"utf8")
  assert.doesNotMatch(js,/new_upstream_Cell_|class Cell\b/)
  const linked=await import(pathToFileURL(out))
  const b={data:1}
  assert.equal(linked.probe(b),b)
  assert.equal(b.data,4)
  assert.equal(linked.mixed(b),b)
  assert.equal(linked.constructedBoxes(),1)
  assert.deepEqual(readFileSync(lib),before)

  for (const [name, extra, pattern] of [
    ["state","val other = 1",/single immutable carrier/],
    ["init","init { println(raw) }",/initializers cannot be erased/],
    ["method","fun twice() = raw.data + raw.data",/unsupported call/],
    ["nested","companion object",/nested classes/]
  ]) {
    await assert.rejects(compile(name,prefix+`
@KjsInline class Invalid(val raw: Carrier<Int>) { ${extra} }
fun wrap(x: Carrier<Int>) = Invalid(x)`,[markers],"application"),pattern)
  }
  await assert.rejects(compile("override",prefix+`
@KjsInline abstract class Base(val raw: Carrier<Int>) {
    open fun read(): Any = raw
}
@KjsInline class Changed(raw: Carrier<Int>) : Base(raw) {
    override fun read(): Any = raw.data
}
fun wrap(x: Carrier<Int>) = Changed(x)`,[markers],"application"),/override changes the carrier operation/)
  await assert.rejects(compile("typecheck",`import upstream.Cell
fun matches(x: Any) = x is Cell<*>`,[markers,lib],"application"),/does not support explicit runtime checks/)
})
