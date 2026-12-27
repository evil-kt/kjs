import {mkdirSync, rmSync, writeFileSync} from "node:fs"
import {dirname, join} from "node:path"
import {fileURLToPath} from "node:url"
import {compileKotlin} from "../lib/kotlin.js"
import {provision} from "../lib/toolchain.js"

// This fixture deliberately uses arbitrary Kotlin declaration names. Only
// the type and call annotations link them to an installed JS package.
export async function nativeContractFixture(dir,{legacy=false}={}) {
  const put=(path,text)=>{
    const file=join(dir,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof text==="string"?text:JSON.stringify(text))
    return file
  }
  const stock=await provision({projection:false,upstreamStdlib:true})
  const library=async(name,files,libraries=[],freeCompilerArgs=[])=>{
    const work=join(dir,name)
    await compileKotlin(files,name,work,work,undefined,undefined,
      {tools:{...stock,compilerOptions:{freeCompilerArgs}},libraries,kind:"check"})
    return join(work,"klib",name+".klib")
  }
  const annotations=await library("annotations",[fileURLToPath(new URL("../tool/annotations/Annotations.kt",import.meta.url))],
    [],["-Xir-module-name=dev.kjs:kjs-annotations"])
  const api=put("original/Api.kt",`@file:JsModule("vue")
package platform
external interface Cell<T> { var value: T }
@JsName("ref") external fun <T> create(value: T): Cell<T>
external fun <T> shallowRef(value: T): Cell<T>
external fun <T: Any> reactive(target: T): T
external fun <T: Any> shallowReactive(target: T): T
@JsName("toRaw") external fun <T> original(input: T): T
@JsName("toRef") external fun pick(row: Any, key: String): dynamic
@JsName("toRefs") external fun all(row: Any): dynamic
`)
  const src=put("original/Wrap.kt",`package bridge
import dev.kjs.*
import kotlin.reflect.KProperty

@KjsInline
@JsType("vue","Ref","value")
class Handle<T>(val raw: platform.Cell<T>) {
    var value: T
        get() = raw.value
        set(input) { raw.value = input }
    operator fun getValue(owner: Any?, p: KProperty<*>) = value
    operator fun setValue(owner: Any?, p: KProperty<*>, input: T) { value = input }
}

@KjsInline
@JsType("vue","Ref","value")
class ReadHandle<T>(val raw: platform.Cell<T>) {
    val value: T get() = raw.value
}
fun readHandle(input:Int) = ReadHandle(platform.create(input))

@JsSignature("typeof import('vue').shallowRef")
fun <T> hold(value: T): Handle<T> = Handle(platform.shallowRef(value))

@JsSignature("typeof import('vue').ref")
fun <T> wrap(value: T): Handle<T> = Handle(platform.create(value))

@JsSignature("typeof import('vue').reactive")
@JsProjection("test.proxy")
fun <T: Any> deep(value: T): T = platform.reactive(value)
fun <T: Any> shallow(value: T): T = platform.shallowReactive(value)
@JsProjection("test.proxy", restore = true)
fun <T> original(value: T): T = platform.original(value)
@JsProjection("unrelated", restore = true)
fun <T> unrelated(value: T): T = value
@JsSignature("typeof import('vue').toRef", resultType = Handle::class)
fun select(row: Any, key: String): dynamic = platform.pick(row, key)
@JsSignature("typeof import('vue').toRefs", resultType = Handle::class)
fun columns(row: Any): dynamic = platform.all(row)
@JsSignature("typeof import('vue').toRefs", resultType = ReadHandle::class, readonlyKeys = true)
fun readColumns(row: Any): dynamic = platform.all(row)
`)
  const lib=await library("bridge",[api,src],[annotations])
  if (legacy) {
    const stale=put("original/Legacy.kt",`package legacy
import bridge.wrap
fun twice(): Int = wrap(wrap(1)).value.value
`)
    await library("legacy",[stale],[annotations,lib])
  }
  rmSync(join(dir,"original"),{recursive:true})
  return lib
}

export const nativeProbe=`import bridge.wrap as wrapCell
import bridge.Handle
import bridge.deep
import bridge.shallow
import bridge.original as unwrap

class Box<T>(val entry: T)
private typealias Wrap<T> = Handle<T>
private enum class Section { Home, List }
private class Query<T>(initial: T) {
    var value by bridge.hold(initial)
}
private fun <T> forwardCell(value:T): Wrap<T> = bridge.hold(value)
private fun <T> nullableCell(value: T?): Handle<T?> = bridge.hold<T?>(value)
private fun <T> send(value:T): T {
    val q = Query(value)
    val box = Box(forwardCell(q.value))
    q.value = box.entry.value
    return q.value
}
fun opaqueViews(): String {
    var calls = 0
    fun initial(): Section { calls++; return Section.Home }
    val first = bridge.hold(initial())
    var section by first
    check(section === Section.Home && calls == 1)
    section = Section.List
    check(first.value === Section.List)
    val empty = Query<Section?>(null)
    empty.value = send(section)
    check(empty.value === Section.List)
    empty.value = null
    check(nullableCell<Section>(empty.value).value == null)
    val explicit = bridge.hold<Section?>(null)
    check(explicit.value == null)
    explicit.value = section
    check(explicit.value === Section.List)
    return first.value.name
}
class Member(val handle: Handle<Int>) {
    var calls = 0
    private fun select(): Handle<Int> { calls++; return handle }
    var amount by select()
}
fun genericViews(): Int {
    val count = create()
    val box = keep(Box(count))
    val unwrapped: Int = deep(box).entry
    val row = dev.kjs.jsObject("count" to count)
    val handle: Handle<Int> = row.count
    val visible: Int = deep(row).count
    check(handle === count && unwrapped == visible)
    val member = Member(handle)
    member.amount++
    check(member.calls == 1)
    var value by keep(row.count)
    value++
    return count.value
}
class State(val count: Handle<Int>)
class MutableState(var count: Handle<Int>)
fun updateProxy(cell: Handle<Int>): Int {
    val state = MutableState(cell)
    val proxy = deep(state)
    proxy.count = 8
    check(state.count === cell)
    return cell.value
}
fun fromProxy(): Int {
    val original = create()
    val s = State(original)
    val value: Int = deep(s).count
    check(s.count === original && shallow(s).count === original)
    check(deep(arrayOf(original))[0].value == 1)
    return value
}
private fun <T> keep(x: T) = x
fun create() = wrapCell(1)
fun nested() = wrapCell(create())
fun once(): Int = nested().value
fun directNested(): Int = wrapCell(wrapCell(1)).value
fun identity(): Handle<Int> {
    val original = create()
    val again = wrapCell(keep(original))
    check(again === original)
    var num by again
    num++
    return again
}
fun write(cell: Handle<Int>) { cell.value++ }
`
