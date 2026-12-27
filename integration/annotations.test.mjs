import assert from "node:assert/strict"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import test from "node:test"
import ts from "typescript"
import { pathToFileURL } from "node:url"
import { compileKotlin } from "../lib/kotlin.js"
import { inspectLibrary } from "../lib/packages.js"
import { provision } from "../lib/toolchain.js"
import { compileProject } from "../tool/compile.mjs"
import { projectionLibraries } from "../tool/klib.mjs"

test("a plain Kotlin/JS library opts dynamic functions into kjs inference with binary annotations", async t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "kjs-annotations-")))
  t.after(() => rmSync(temp, {recursive:true, force:true}))
  function put(name, data) {
    const file = join(temp, name)
    mkdirSync(dirname(file), {recursive:true})
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data))
    return file
  }

  // Stock K2JSCompiler, upstream stdlib and no compiler plugin or kjs runtime.
  const stock = await provision({projection:false, upstreamStdlib:true})
  async function klib(name, file, libraries = [], freeCompilerArgs = []) {
    const dir = join(temp, name)
    const tools = {...stock, compilerOptions:{freeCompilerArgs}}
    await compileKotlin([file], name, dir, dir, undefined, undefined, {tools, libraries, kind:"check"})
    return join(dir, "klib", name + ".klib")
  }
  const annotations = process.env.KJS_ANNOTATIONS_KLIB ?? await klib("annotations", join(import.meta.dirname, "../tool/annotations/Annotations.kt"),
    [], ["-Xir-module-name=dev.kjs:kjs-annotations"])
  assert.equal(inspectLibrary(annotations).module, "dev.kjs:kjs-annotations")
  const model = await klib("records", put("Records.kt", `package records
import dev.kjs.JsSignature
import dev.kjs.JsType
import dev.kjs.KjsInline

external interface Storage<T> { var entry: T }
@JsType("sample-lib","Cell","entry")
@KjsInline class Handle<T>(val raw: Storage<T>) {
    var entry: T
        get() = raw.entry
        set(input) { raw.entry = input }
}
fun makeHandle(input: Int): Handle<Int> {
    val obj: dynamic = js("({})")
    obj.entry = input
    return Handle(obj.unsafeCast<Storage<Int>>())
}

@JsSignature("<const E extends readonly (readonly [any, unknown])[]>(...entries: E): string extends E[number][0] ? any : E[number][0] extends string ? { [P in E[number] as P[0]]: P[1] } : any")
fun make(vararg pairs: Pair<dynamic,dynamic>): dynamic {
    val o = js("{}")
    for ((key, value) in pairs) o[key] = value
    return o
}

@JsSignature("typeof import('sample-lib').show")
fun <T> display(value: T): Any = if (value is Int) value > 0 else value.toString()

@JsSignature("(): string")
fun concrete(): Int = 4

fun make(value: Int): dynamic = js("({anyKey: value})")

@JsSignature("(...ids: string[]): number")
fun strict(vararg ids: dynamic): dynamic = ids.size
`), [annotations])
  assert.deepEqual(projectionLibraries([model]), [])
  const invalid = `import records.make as record
fun invalid(ids: Array<Int>) {
    val book = record("info" to record("page" to 7))
    val wrong: String = book.info.page
    val missing = book.info.email
    records.strict(*ids)
    records.display(false)
}
`
  await klib("traditional", put("Traditional.kt", invalid), [annotations, model])

  const app = join(temp, "app")
  put("app/package.json", {name:"books", type:"module", dependencies:{records:"1.0.0"}})
  put("app/node_modules/sample-lib/package.json", {name:"sample-lib",types:"index.d.ts"})
  put("app/node_modules/sample-lib/index.d.ts", `export interface Cell<T> { entry: T }
export function show(input: string): string
export function show(input: number): boolean
`)
  put("app/kotlin.json", {name:"books", platform:["kotlin","es"],
    compilerOptions:{freeCompilerArgs:["-Xir-per-module"]}, output:{type:"library",dir:"dist"}})
  put("app/node_modules/records/package.json", {name:"records", version:"1.0.0", kjs:{format:1, libraries:["./klib"]}})
  const libs = join(app, "node_modules/records/klib")
  mkdirSync(libs)
  copyFileSync(model, join(libs, "records.klib"))
  put("app/src/Invalid.kt", invalid)
  await assert.rejects(compileProject(app), error => {
    assert.match(error.message, /expected 'String', actual 'Int'/)
    assert.match(error.message, /unresolved reference 'email'/i)
    assert.match(error.message, /TS2345.*number.*not assignable to string/)
    assert.match(error.message, /Invalid\.kt:7:21: error: TS2769.*display/)
    return true
  })

  // An explicit annotations KLIB must also work, with exactly one owner of each annotation.
  copyFileSync(annotations, join(libs, "annotations.klib"))
  rmSync(join(app, "src/Invalid.kt"))
  put("app/src/Main.kt", `import records.make as record
import records.concrete
import records.Handle as Foreign
import records.makeHandle
import records.display as show
import dev.kjs.JsSignature
import dev.kjs.JsIgnore

@JsSignature("typeof import('sample-lib').show")
fun showFromJs(value: dynamic): dynamic = if (jsTypeOf(value) == "number") value > 0 else value
fun openCell() = keep(makeHandle(5))
fun changeCell(cell: Foreign<Int>) { cell.entry++ }
class Handle(val entry: Int)
fun localCell() = Handle(2)
@JsIgnore fun hidden(): Int = record(3).anyKey
@JsSignature("<T>(value: T): T")
fun identity(value: dynamic): dynamic = value

private fun <T> keep(value: T): T = value
fun book() = record("info" to record("page" to 7))
fun byKey(key: String) = record(key to 7)
fun numeric() = record(1 to "one")
fun dashed() = record("data-id" to 4)
fun spread() = record(*arrayOf("day" to 3, "night" to false))
private fun pass(vararg pairs: Pair<dynamic, dynamic>) = record(*pairs)
private fun stored(pair: Pair<String,Int>) = record(pair)
fun verify(): Int {
    val positive: Boolean = show(1)
    val title: String = show("books")
    check(positive && title == "books")
    check(hidden() == 3)
    check(pass("y" to 8).y == 8 && stored("x" to 27).x == 27)
    val result = keep(book())
    val page: Int = result.info.page
    result.info.page = page + 1
    return identity(result.info.page) + concrete()
}
`)
  const build = await compileProject(app)
  const api = await import(pathToFileURL(build.js))
  assert.equal(api.verify(), 12)
  assert.deepEqual(api.book(), {info:{page:7}})
  assert.deepEqual(api.byKey("rating"), {rating:7})
  assert.deepEqual(api.numeric(), {"1":"one"})
  assert.deepEqual(api.dashed(), {"data-id":4})
  assert.deepEqual(api.spread(), {day:3, night:false})
  assert.ok(!("hidden" in api))
  const dts = readFileSync(build.types, "utf8")
  assert.match(dts, /identity<T>\(value: T\): T/)
  assert.match(dts, /book\(\): \{ info: \{ page: number \} \}/)
  assert.match(dts, /byKey\(key: string\): any/)
  assert.match(dts, /spread\(\): \{ day: number; night: boolean \}/)
  assert.doesNotMatch(dts, /hidden/)
  assert.equal(api.showFromJs(2),true)
  assert.match(dts,/showFromJs: typeof import\("sample-lib"\)\.show/)
  const cell=api.openCell()
  assert.equal(cell.entry,5)
  api.changeCell(cell)
  assert.equal(cell.entry,6)
  assert.match(dts,/openCell\(\): import\("sample-lib"\)\.Cell<number>/)
  assert.match(dts,/changeCell\(cell: import\("sample-lib"\)\.Cell<number>/)
  assert.match(dts,/localCell\(\): Handle/)
  const consumer=put("app/use.mts",`import {openCell,changeCell} from "./dist/${build.js.split(/[\\/]/).pop()}"
const cell = openCell()
changeCell(cell)
const amount: number = cell.entry
// @ts-expect-error numeric carrier must not silently become any
cell.entry = "bad"
`)
  const program=ts.createProgram([consumer],{strict:true,noEmit:true,types:[],module:ts.ModuleKind.NodeNext,target:ts.ScriptTarget.ES2022})
  const errors=ts.getPreEmitDiagnostics(program)
  assert.deepEqual(errors.map(d=>ts.flattenDiagnosticMessageText(d.messageText," ")),[])
})
