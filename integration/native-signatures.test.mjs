import assert from "node:assert/strict"
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {dirname, join} from "node:path"
import {fileURLToPath, pathToFileURL} from "node:url"
import test from "node:test"
import {isRef,watch} from "vue"
import {nativeContractFixture,nativeProbe} from "../scripts/native-contract-fixture.mjs"
import ts from "typescript"
import {compileProject} from "../tool/compile.mjs"

test("native signatures keep Kotlin delegates and reuse the existing reference through a binary library", {timeout:200000}, async t=>{
  const dir=realpathSync(mkdtempSync(join(tmpdir(),"kjs-native-contract-")))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const lib=await nativeContractFixture(dir)
  const incoming=readFileSync(lib)
  const put=(path,text)=>{
    const file=join(dir,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof text==="string"?text:JSON.stringify(text))
    return file
  }
  const app=join(dir,"app")
  put("app/package.json",{name:"use-bridge",type:"module",dependencies:{bridge:"1.0.0",vue:"*",guards:"1.0.0"}})
  put("app/node_modules/guards/package.json",{name:"guards",version:"1.0.0",types:"index.d.ts"})
  put("app/node_modules/guards/index.d.ts",`
    export function constrained<T extends {id:number}>(x:T): import("vue").Ref<T>
    export function overloaded(x:string): number
    export function overloaded<T>(x:T): import("vue").Ref<T>
    export function conditional<T>(x:T): T extends {id:number} ? import("vue").Ref<T> : number
  `)
  put("app/kotlin.json",{name:"probe",platform:["kotlin","es"],
      compilerOptions:{freeCompilerArgs:["-Xir-per-module"]},output:{type:"library",dir:"dist"}})
  put("app/node_modules/bridge/package.json",{name:"bridge",version:"1.0.0",kjs:{format:1,libraries:["./klib"]}})
  const libs=join(app,"node_modules/bridge/klib")
  mkdirSync(libs)
  copyFileSync(lib,join(libs,"bridge.klib"))
  for (const pkg of ["vue","@vue"])
    symlinkSync(fileURLToPath(new URL("../node_modules/"+pkg,import.meta.url)),join(app,"node_modules",pkg),"junction")
  put("app/src/Probe.kt",nativeProbe+`
fun <T> relay(cell: Handle<T>): Handle<T> = cell
fun readonlyCell() = bridge.readHandle(4)
fun proxyRow() = deep(State(create()))
fun rawRow() = State(create())
fun shallowRow() = shallow(State(create()))
fun cells(): Array<Handle<Int>> = arrayOf(create())
fun firstCell(items: Array<Handle<Int>>) = items[0]
fun applyToCell(input: (Handle<Int>)->Int) = input(create())
class OtherState(val count: Handle<Int>)
fun restoreView() = unwrap(deep(State(create())))
fun inlineRow() = dev.kjs.jsObject("count" to wrapCell(5))
fun fieldView() = bridge.select(deep(dev.kjs.jsObject("count" to 5)), "count")
fun allViews() = bridge.columns(deep(dev.kjs.jsObject("count" to 5, "title" to "draft")))
fun lockedViews() = bridge.readColumns(deep(dev.kjs.jsObject("count" to 5)))
fun nestedView() = bridge.select(shallow(dev.kjs.jsObject("book" to dev.kjs.jsObject("pages" to 8))), "book")
fun readNested(): Int = nestedView().value.pages
fun useView(): Int {
    val view: Handle<Int> = fieldView()
    var n by view
    n += 2
    return view.value
}
fun projectedKeys(): Int {
    val row = shallow(dev.kjs.jsObject("count" to wrapCell(5)))
    val column = bridge.select(row, "count")
    val all = bridge.columns(row)
    val n: Int = column.value
    check(n == 5 && all.count.value == n)
    all.count.value = 7
    check(row.count.value == 7)
    column.value = 9
    return row.count.value
}
fun restoreGeneric(): Handle<Int> {
    val row = State(create())
    val view = deep(row)
    val restored: State = unwrap(keep(view))
    check(restored === row && unwrap(row) === row)
    check(unwrap(shallow(row)).count === row.count)
    val sameShape: OtherState = unwrap(deep(OtherState(create())))
    val projected: Int = bridge.unrelated(view).count
    check(sameShape.count.value == projected)
    val record = dev.kjs.jsObject("count" to row.count)
    val fromRecord: Handle<Int> = unwrap(deep(record)).count
    check(fromRecord === row.count)
    return restored.count
}
`)
  const trace=join(dir,"calls.tsv")
  const old=process.env.KJS_INFERENCE_TRACE
  process.env.KJS_INFERENCE_TRACE=trace
  t.after(()=>{if (old===undefined) delete process.env.KJS_INFERENCE_TRACE; else process.env.KJS_INFERENCE_TRACE=old})
  const built=await compileProject(app)
  const calls=readFileSync(trace,"utf8").split("\n").map(line=>line.split("\t"))
  assert.ok(calls.some(([,path,name,,kind])=>path==="local" && name==="hold" && kind==="externalType"))
  assert.ok(calls.some(([,path,name])=>path==="typescript" && name==="select"))
  const mod=await import(pathToFileURL(built.js))
  assert.equal(mod.opaqueViews(),"List")
  assert.equal(mod.once(),1)
  assert.equal(mod.fromProxy(),1)
  assert.equal(mod.genericViews(),3)
  assert.equal(mod.directNested(),1)
  const first=mod.identity()
  assert.ok(isRef(first))
  assert.equal(first.value,2)
  const updates=[]
  const stop=watch(first,x=>updates.push(x),{flush:"sync"})
  mod.write(first)
  assert.equal(mod.updateProxy(first),8)
  stop()
  assert.deepEqual(updates,[3,8])
  assert.equal(mod.nested().value,1)
  const dts=readFileSync(built.types,"utf8")
  assert.match(dts,/nested\(\): import\("vue"\)\.Ref<number>/)
  assert.doesNotMatch(dts,/\/\*\s*(?:Read)?Handle\b|class (?:Read)?Handle\b/)
  assert.equal(mod.relay(first),first)
  assert.equal(mod.readonlyCell().value,4)
  assert.equal(mod.proxyRow().count,1)
  assert.equal(mod.shallowRow().count.value,1)
  assert.equal(mod.rawRow().count.value,1)
  assert.ok(isRef(mod.restoreView().count))
  assert.ok(isRef(mod.restoreGeneric()))
  assert.ok(isRef(mod.inlineRow().count))
  assert.ok(isRef(mod.fieldView()))
  assert.ok(isRef(mod.allViews().title))
  assert.equal(mod.useView(),7)
  assert.equal(mod.readNested(),8)
  assert.equal(mod.projectedKeys(),9)
  assert.equal(mod.firstCell([first]),first)
  assert.equal(mod.applyToCell(input=>input.value),1)
  const consumer=put("app/use.mts",`import {nested, write, relay, cells, firstCell, readonlyCell, applyToCell, proxyRow, rawRow, shallowRow} from "./dist/${built.js.split(/[\\/]/).pop()}"
import {restoreView,restoreGeneric} from "./dist/${built.js.split(/[\\/]/).pop()}"
const original: import("vue").Ref<number> = restoreView().count
import {fieldView,allViews,lockedViews} from "./dist/${built.js.split(/[\\/]/).pop()}"
import {watch,type Ref} from "vue"
const single: Ref<number> = fieldView()
import {nestedView} from "./dist/${built.js.split(/[\\/]/).pop()}"
const book: Ref<{pages:number}> = nestedView()
const field: Ref<string> = allViews().title
const locked: Readonly<Ref<number>> = lockedViews().count
watch(fieldView(), value => {const n: number = value})
// @ts-expect-error retains the number payload
fieldView().value = "bad"
// @ts-expect-error readonly field remains readonly
lockedViews().count.value = 2
// @ts-expect-error readonly map also disallows replacement
lockedViews().count = locked
// @ts-expect-error the title field has a different payload
const numeric: Ref<number> = allViews().title
const restored: number = restoreGeneric().value
// @ts-expect-error the raw field is the original reference
const badOriginal: number = restoreView().count
const x = nested()
const n: number = x.value
write(x)
const a: number = relay(x).value
const b: number = firstCell(cells()).value
const r: number = readonlyCell().value
const deepRead: number = proxyRow().count
const direct: number = rawRow().count.value
const shallowRead: number = shallowRow().count.value
// @ts-expect-error already unwrapped on a deep proxy
proxyRow().count.value
// @ts-expect-error Kotlin val remains read-only
proxyRow().count = 4
applyToCell(ref => ref.value + 1)
// @ts-expect-error read-only payload
readonlyCell().value = 10
// @ts-expect-error wrong generic payload
const wrong: string = relay(x).value
// @ts-expect-error nested array element
cells()[0].value = "bad"
// @ts-expect-error wrong callback parameter
applyToCell((n: string) => n.length)
// @ts-expect-error native Ref has only one value layer
x.value.value
`)
  const program=ts.createProgram([consumer],{strict:true,noEmit:true,types:[],module:ts.ModuleKind.NodeNext,target:ts.ScriptTarget.ES2022})
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d=>ts.flattenDiagnosticMessageText(d.messageText," ")),[])
  assert.deepEqual(readFileSync(lib),incoming)
  put("app/src/Invalid.kt",`import bridge.Handle
fun wrong(): Handle<Int> = nested().value
fun twice(): Int = nested().value.value
fun invalidDeep(): Int = bridge.deep(State(create())).count.value
fun invalidWrite() { bridge.deep(State(create())).count = 7 }
fun wrongRaw(): Int = bridge.original(bridge.deep(State(create()))).count
fun wrongRecord(): Int {
    val row = dev.kjs.jsObject("count" to create())
    return bridge.original(bridge.deep(row)).count
}
fun wrongKeys(): Int {
    val row = bridge.shallow(dev.kjs.jsObject("count" to bridge.wrap(5)))
    bridge.select(row, "count").value.value
    bridge.columns(row).count.value.value
    bridge.select(row, "count").value = "wrong"
    bridge.select(row, "unknown")
    return row.count.value
}
fun wrongLocked() { lockedViews().count.value = 2 }
private class First { enum class Kind { Home } }
private class Second { enum class Kind { Home } }
private fun wrongEnum() { bridge.hold(First.Kind.Home).value = Second.Kind.Home }
private class Outer<T>(val t:T) {
    val cell = bridge.hold(t)
    fun <T> wrongScope(other:T) { cell.value = other }
}
private class Left(val name:String)
private class Right(val name:String)
private fun wrongClass() { bridge.hold(Left("a")).value = Right("b") }
@dev.kjs.JsSignature("typeof import('guards').constrained")
private fun <T> gated(value:T): Handle<T> = bridge.hold(value)
private fun <T> cannotAssumeId(value:T) = gated(value)
@dev.kjs.JsSignature("typeof import('guards').overloaded")
private fun <T> pick(value:T): Handle<T> = bridge.hold(value)
private fun <T> cannotPick(value:T) = pick(value)
@dev.kjs.JsSignature("typeof import('guards').conditional")
private fun <T> branch(value:T): Handle<T> = bridge.hold(value)
private fun <T> cannotAssumeBranch(value:T) = branch(value)
private fun nullableConstraint() = gated<First.Kind?>(null)
private fun notNullable() = bridge.hold<First.Kind>(null)
`)
  await assert.rejects(compileProject(app),err=>{
    assert.match(err.message,/Invalid.kt:2:.*(?:mismatch|expected).*Int/)
    assert.match(err.message,/Invalid.kt:3:.*unresolved reference 'value'/i)
    assert.match(err.message,/Invalid.kt:4:.*unresolved reference 'value'/i)
    assert.match(err.message,/Invalid.kt:5:.*(?:reassigned|readonly|immutable)/i)
    assert.match(err.message,/Invalid.kt:6:.*(?:mismatch|expected).*Int/i)
    assert.match(err.message,/Invalid.kt:9:.*(?:mismatch|expected).*Int/i)
    for (const line of [13,14]) assert.match(err.message,new RegExp("Invalid.kt:"+line+":.*unresolved reference 'value'","i"))
    assert.match(err.message,/Invalid.kt:15:.*(?:mismatch|expected|assign)/i)
    assert.match(err.message,/Invalid.kt:16:.*(?:TS2|unknown)/i)
    assert.match(err.message,/Invalid.kt:19:.*(?:val|reassigned|immutable)/i)
    for (const line of [22,25,29]) assert.match(err.message,new RegExp("Invalid.kt:"+line+":.*(?:mismatch|expected)","i"))
    for (const line of [32,35,38]) assert.match(err.message,new RegExp("Invalid.kt:"+line+":.*(?:structural|constraint)","i"))
    assert.match(err.message,/Invalid.kt:39:.*(?:structural|constraint)/i)
    assert.match(err.message,/Invalid.kt:40:.*(?:null|mismatch)/i)
    return true
  })
})
