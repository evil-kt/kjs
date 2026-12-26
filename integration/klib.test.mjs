import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { unzipSync } from "fflate"
import { installConsumer, isolateTestConsumer, stageConsumer } from "../scripts/klib.mjs"
import { projectionLibraries } from "../tool/klib.mjs"
import { compileKotlin } from "../lib/kotlin.js"
import { projectionEntry } from "../lib/packages.js"
import { provision } from "../lib/toolchain.js"
import { pluginDir } from "../tool/compiler.mjs"
import { compileProject, prepareInputs } from "../tool/compile.mjs"
import { projectApi } from "../tool/api.mjs"
import { projectAt, sources } from "../tool/project.mjs"
import { startInference } from "../tool/service.mjs"

const read = path => readFileSync(path, "utf8")
const write = (file, value) => writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value))
const entries = file => unzipSync(readFileSync(file))
const defines = (archive, pkg) => Object.keys(archive).some(f =>
  f.startsWith("default/linkdata/package_" + pkg + "/") && f.endsWith(".knm"))

test("two independent npm KLIBs feed a fresh CLI, offline FIR and a re-export", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kjs-klib-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = join(root, "app")
  stageConsumer(app)
  installConsumer(app)
  const cli = join(app, "node_modules/@evil-kt/kjs/bin/kjs.mjs")
  const trace = join(root, "trace.tsv")
  function build(cwd, { failure = false, force = true } = {}) {
    write(trace, "")
    const result = spawnSync(process.execPath, [cli, "compile", ...(force ? ["--force"] : [])], {
      cwd, encoding: "utf8", env: { ...process.env, KJS_INFERENCE_TRACE: trace,
        KJS_INFERENCE_MODE: "local" }
    })
    const output = result.stdout + result.stderr
    if (result.error) throw result.error
    if (failure) assert.notEqual(result.status, 0, output)
    else assert.equal(result.status, 0, output)
    return output
  }
  const paths = ["records","lookup"].map(name => join(app,"node_modules/@kjs-example",name,"dist",name + ".klib"))
  const libs = projectionLibraries(paths)
  const p = projectAt(app)
  const tools = await provision(p.tools)

  await t.test("two dual packages ship KLIB, ESM and types with no Kotlin source or duplicate markers", () => {
    assert.equal(libs.length, 2)
    execFileSync(process.execPath,[cli,"setup","--offline"],{cwd:app})
    assert.ok(existsSync(join(app,"node_modules/@evil-kt/stdlib/dist/stdlib.mjs")))
    execFileSync(process.execPath,["--input-type=module","--eval",`
      import assert from "node:assert/strict"
      import {Pair} from "@evil-kt/stdlib"
      import {entry} from "@kjs-example/records"
      import {isEntry,entryRank} from "@kjs-example/lookup"
      const pair=entry("Ada",4)
      assert.ok(pair instanceof Pair && isEntry(pair))
      assert.equal(entryRank(pair),4)
    `],{cwd:app})
    assert.equal(tools.classpath.filter(f => f.endsWith("/dev.kjs.runtime.klib")).length, 1)
    const markers = tools.classpath.find(f => f.endsWith("/dev.kjs.runtime.klib"))
    assert.ok(defines(entries(markers), "dev.kjs"))
    const nested = []
    for (const [i, lib] of libs.entries()) {
      assert.equal(lib.format, 2)
      const dir = join(app, "node_modules/@kjs-example", lib.module)
      assert.deepEqual(readdirSync(dir, { recursive: true }).sort(), ["dist",
        ...[".d.mts",".klib",".mjs"].map(ext=>"dist/"+lib.module+ext), "package.json"])
      const files = entries(paths[i])
      assert.ok(!defines(files, "dev.kjs"))
      assert.ok(!defines(files, "dev.kjs.projections"))
      const binary = Object.values(files).map(b=>Buffer.from(b).toString("latin1")).join("")
      assert.doesNotMatch(binary,/(?:Shape|Deferred)_[0-9a-f]{24}/)
      assert.doesNotMatch(binary,/kjs-producer-|\/private\/var\/folders\/|\/Users\//)
      assert.match(binary,/JsView/)
      assert.ok(!Object.keys(files).some(k => /\.(kt|[cm]?[jt]s)$/.test(k)))
      const text = Buffer.from(files[projectionEntry]).toString()
      assert.doesNotMatch(text, /__kjs_call__|kjs-producer-|\.d\.[cm]?ts|\/Users\//)
      const preset = lib.symbols.find(s => s.name.endsWith(".preset"))
      assert.equal(preset.types.length, 1)
      assert.equal(preset.result,"dev.kjs.jsinfer")
      assert.match(preset.types[0],/^row_[0-9a-f]{24}$/)
      const linkdata = Object.entries(files).filter(([key])=>key.endsWith(".knm")).map(([,bytes])=>Buffer.from(bytes).toString("latin1")).join("")
      assert.ok(linkdata.includes(preset.types[0]))
      assert.equal(lib.types.length, 2)
      const other = lib.types.find(t => t.id !== preset.types[0])
      assert.deepEqual(other.tree[2], ["record","",["var","rank",["int",""]]])
      nested.push(other.id)
      for (const s of lib.symbols.filter(s => s.signature)) {
        assert.equal(s.plan[0], "plan")
        assert.match(s.digest, /^[0-9a-f]{64}$/)
      }
    }
    assert.notEqual(nested[0], nested[1], "independent KLIBs must keep unambiguous metadata keys")
    assert.ok(libs[1].symbols.find(s => s.name.endsWith(".field")).plan)
    assert.ok(libs[1].symbols.find(s => s.name.endsWith(".badge")).plan[2].length > 2)
    assert.ok(!existsSync(join(app,".kjs")))
  })

  await t.test("no ambient or bundled TS declarations can participate in the consumer build", () => {
    isolateTestConsumer(app, root)
    for (const lib of libs) assert.deepEqual(readdirSync(join(app,"node_modules/@kjs-example",lib.module,"dist")),
      [lib.module + ".klib"])
  })

  await t.test("only the new outer row is inferred, generic KLIB rules run locally", () => {
    build(app)
    const calls = read(trace).trim().split("\n").map(line => line.split("\t"))
    assert.ok(calls.every(([,route]) => ["local", "cache"].includes(route)), read(trace))
    assert.deepEqual(calls.filter(([,route]) => route === "local").map(([, ,name,,type]) => [name,type]),
      [["record","shape"],["field","shape"],["field","int"],["field","string"],["field","int"],["describe","string"]])
    const current = join(app,".kjs/current")
    assert.ok(!existsSync(join(current, "bindings/Shapes.kt")))
    assert.ok(!existsSync(join(current,"bindings/JsSignature.kt")))
    assert.ok(!defines(entries(join(current,"consumer.klib")), "dev.kjs.projections"))
    const files = readdirSync(join(app,"dist"),{recursive:true})
    assert.ok(files.includes("consumer.mjs"))
    assert.ok(files.some(f=>f.startsWith("kotlin_consumer/") && f.endsWith("/Consumer.mjs")))
    assert.ok(files.some(f=>f.startsWith("kotlin_records/") && f.endsWith("/Records.mjs")))
    assert.ok(files.some(f=>f.startsWith("kotlin_lookup/") && f.endsWith("/Lookup.mjs")))
    assert.ok(!files.some(f=>f.startsWith("kotlin-kotlin-stdlib") || /\.(d\.mts|klib)$/.test(f)))
    assert.equal(execFileSync(process.execPath, ["run.mjs"], { cwd:app, encoding:"utf8" }).trim(), "Ada/4 KJS/7")
    assert.match(build(app, { force: false }), /cache hit/)
    assert.equal(read(trace), "")
  })

  await t.test("single-pass compilation with no inference socket and no producer files", async () => {
    const work = join(root, "offline")
    mkdirSync(work)
    const api = projectApi(p)
    prepareInputs(p, api, tools, work)
    assert.deepEqual(api.files, [])
    assert.deepEqual(api.context.options.lib, [])
    assert.deepEqual(api.context.roots, [])
    assert.deepEqual(api.context.contracts, [])
    const service = await startInference(api.header, api.base, api.context)
    const socket = join(work,"disconnected")
    try { copyFileSync(service.endpoint + ".ir", socket + ".ir") } finally { await service.close() }
    assert.ok(!existsSync(socket))
    await compileKotlin(sources(p).kotlin, p.module, work, join(work, "out"), await pluginDir(tools),
      { socket }, { tools, kind: "library" })
    assert.ok(!defines(entries(join(work,"out/consumer.klib")),"dev.kjs.projections"))
    assert.equal((await import(join(work, "out/consumer.mjs"))).run(), "Ada/4 KJS/7")
  })

  await t.test("misspelled keys, read-only members, bad reads and bad writes are diagnosed", () => {
    const file = join(app,"src/Negative.kt")
    write(file, `package example.consumer
import example.lookup.field
import example.lookup.preset as badge
import example.records.preset
import example.records.record
fun invalid() {
    val user = preset()
    val other = record("profile" to user)
    user.email
    other.profile.meta.email
    other.profile.meta.rank = "4"
    val text: String = field(user.meta, "rank")
    field(user.meta, "email")
    badge().note.length
    badge().code = "other"
}`)
    try {
      const text = build(app, { failure: true })
      assert.equal(text.match(/unresolved reference 'email'/gi)?.length, 2, text)
      assert.match(text, /assignment type mismatch.*String.*Int/i)
      assert.match(text, /initializer type mismatch.*String.*Int/i)
      assert.match(text, /TS2345.*email.*rank/)
      assert.match(text, /val.*cannot be reassigned/i)
      assert.match(text, /Negative\.kt:\d+:\d+: error: (?:unsafe call|only safe).*'String\?'/i)
      assert.doesNotMatch(text, /unknown receiver|already bound|needs TypeScript/i)
    } finally { rmSync(file) }
  })

  await t.test("a re-export refers to its owner and can be used by another fresh JVM", () => {
    const file = join(app,"src/Bridge.kt")
    write(file, `package example.consumer
import example.lookup.badge
import example.lookup.field
import example.records.preset
import example.records.record
fun nested() = record("profile" to preset())
fun readNested(): Int = record("profile" to preset()).profile.meta.rank
fun newInstantiation(): String = field(badge("gold").meta, "rank")
val original = preset()`)
    build(app)
    const out = join(app,".kjs/current/consumer.klib")
    const indices = projectionLibraries([...paths,out])
    const bridge = indices.at(-1)
    assert.deepEqual(bridge.symbols.map(s => s.name).sort(), ["example.consumer.nested","example.consumer.original"])
    assert.equal(bridge.references.length, 1)
    assert.equal(bridge.references[0].module, "records")
    assert.equal(bridge.types.length, 1)
    assert.throws(() => projectionLibraries([out]), /Missing or stale projection records\./)
    const leaf = join(root, "leaf")
    const module = join(leaf, "node_modules/bridge")
    mkdirSync(join(leaf, "src"), { recursive: true })
    mkdirSync(module, { recursive: true })
    copyFileSync(out, join(module, "consumer.klib"))
    write(join(module, "package.json"), { name:"bridge", version:"1.0.0", kjs:{ format:1, libraries:["./consumer.klib"] },
      dependencies:{ "@kjs-example/records":"1.0.0", "@kjs-example/lookup":"1.0.0" } })
    for (const name of ["records", "lookup"]) {
      const here = join(leaf, "node_modules/@kjs-example", name)
      const dep = join(app, "node_modules/@kjs-example", name)
      mkdirSync(join(here,"dist"),{recursive:true})
      for (const f of ["package.json","dist/" + name + ".klib"]) copyFileSync(join(dep,f),join(here,f))
    }
    write(join(leaf,"package.json"), { name:"leaf", dependencies:{ bridge:"1.0.0" } })
    write(join(leaf,"kotlin.json"), { name:"leaf", platform:"kotlin", typescript:{fallback:"error"},
      output:{ type:"application", dir:"dist" } })
    write(join(leaf,"src/Leaf.kt"), `import example.consumer.*
import example.lookup.field
fun main() {
    check(newInstantiation() == "gold")
    check(readNested() == 3)
    val p = nested().profile
    val value: Int = field(p.meta, "rank")
    p.meta.rank = value + 1
    val who: String = field(original, "name")
    println(who + "/" + p.meta.rank)
}`)
    build(leaf)
    const output = execFileSync(process.execPath, [join(leaf,"dist/leaf.mjs")], { encoding: "utf8" })
    assert.equal(output.trim(), "Ada/4")
  })
})

test("Kotlin 2.4.21: dependent environments consume an indexed KLIB and invalidate on ABI change", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kjs-klib-env-")))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  write(join(root,"package.json"), { name:"kjs-environments", private:true })
  const env = { compilerOptions:{ version:"2.4.21" }, compilerPlugins:["kjs"], typescript:{fallback:"error"} }
  const upstream = { ...env, name:"records", include:["records/*.kt"], platform:["kotlin","es"], output:{type:"klib"} }
  const downstream = { ...env, name:"view", include:["view/*.kt"], platform:"kotlin", dependsOn:["records"], output:{type:"application"} }
  const config = join(root,"kotlin.json")
  write(config, [upstream, downstream])
  for (const dir of ["records","view"]) mkdirSync(join(root,dir))
  const producer = join(root,"records/Records.kt")
  const original = read(new URL("../examples/klib/records/src/Records.kt",import.meta.url))
  write(producer, original)
  const app = join(root,"view/Main.kt")
  write(app, `import example.records.*
fun main() {
    val p = record("profile" to preset()).profile
    val n: Int = p.meta.rank
    p.meta.rank = n + 1
    println(p.name + "/" + p.meta.rank)
}`)
  const compile = () => compileProject(root, { env:"view" })
  const result = await compile()
  assert.equal(execFileSync(process.execPath,[result.js],{encoding:"utf8"}).trim(),"Ada/4")
  assert.ok((await compile()).results.every(r => !r.changed))
  write(producer, original.replace('"rank" to 3','"rank" to "three"'))
  await assert.rejects(compile, /initializer type mismatch.*Int.*String/i)
  // Disabling all compiler plugins must disable structural member resolution.
  write(config, [upstream, { ...downstream, compilerPlugins:[] }])
  write(app, `import example.records.preset
fun main() {
    val n: String = preset().meta.rank
    println(n)
}`)
  await assert.rejects(compile,/unresolved reference 'meta'/i)
  write(app, read(app).replace("preset().meta.rank", "preset().asDynamic().meta.rank"))
  const plain = await compile()
  assert.equal(execFileSync(process.execPath,[plain.js],{encoding:"utf8"}).trim(),"three")
})

test("an aliased signature needs no ES library and a recursive TS receiver keeps its method", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "kjs-klib-mixed-")))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  write(join(root,"package.json"), { name:"mixed", private:true })
  const env = { platform:"kotlin", compilerPlugins:["kjs"], typescript:{ fallback:"error" } }
  const entries = [
    { ...env, name:"plain", include:["plain/*.kt"], output:{ type:"klib" } },
    { name:"mixed", platform:"browser", include:["mixed/*.kt"], typescript:{api:"mixed/api.ts"},
      output:{ type:"library", dir:"dist" } },
    { ...env, name:"view", include:["view/*.kt"], dependsOn:["plain","mixed"], output:{ type:"check" } }
  ]
  write(join(root,"kotlin.json"), entries)
  for (const { name } of entries) mkdirSync(join(root,name))
  write(join(root,"plain/Box.kt"), `package plain
import dev.kjs.JsSignature as Signature
import dev.kjs.jsinfer
@Signature("<T>(v: T): { item: T }")
fun box(value: dynamic): jsinfer {
    val obj = js("({})")
    obj.item = value
    return obj
}
@Signature("<T, K extends keyof T>(obj: T, k: K): T[K]")
fun field(obj: dynamic, k: String): jsinfer = obj[k]
fun defaults() = box(3)`)
  write(join(root,"mixed/api.ts"), `export interface App { name:string; child:App; greet(...words:string[]):string }
export function app():App { return { name:"demo",get child(){return this},greet(...words){return this.name + words.join("")} } }`)
  write(join(root,"mixed/State.kt"), `@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package sample
import dev.kjs.tables.app
class Service { val state = app() }
@JsExport fun name(): String = Service().state.name`)
  const file = join(root,"view/Main.kt")
  const valid = `import plain.*
import sample.Service
fun run() {
    val a: Int = defaults().item
    val b: String = box("gold").item
    val s = Service().state
    val n: String = field(s.child, "name")
}`
  write(file, valid)
  const compile = () => compileProject(root,{env:"view"})
  const result = await compile()
  const js = result.results.find(r => r.name === "mixed").js
  assert.equal((await import(js)).name(), "demo")
  write(file, valid.replace('field(s.child, "name")', 's.greet("hi")'))
  await compile()
  write(file, valid.replace('field(s.child, "name")', 's.greet(4)'))
  await assert.rejects(compile, /TS2345|TS2769/)
})
