// Verify the actual published Kotlin source fragments. No IR dumps or JVM
// compiler results are read by these tests.
import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs"
import { resolve, join } from "node:path"
import { pathToFileURL } from "node:url"
import { strFromU8, unzipSync } from "fflate"
const selfHosted = typeof WebAssembly === "undefined"
const full = selfHosted && process.env.KJS_TEST_KMR_FULL === "1"
const {compileKotlin} = full ? await import("../build/full/kjs-kmr.mjs") :
  selfHosted ? await import("../build/bootstrap-js/kjs-kmr.mjs") : await import("../build/compiler/kjs-kmr.mjs")

const home = resolve(process.env.KMR_HOME || resolve(import.meta.dirname, "../../../../kmr"))
const output = resolve(import.meta.dirname, full ? "../build/verification-full" : selfHosted ? "../build/verification-js" : "../build/verification")
function locate() {
  if (process.env.KMR_LIBRARY_SOURCES) return resolve(process.env.KMR_LIBRARY_SOURCES)
  const dir = join(home, "build/distributions")
  const zips = readdirSync(dir).filter(name => /^kmr-sources-.*\.zip$/.test(name))
  assert.equal(zips.length, 1, "Build kmrSourcesZip or select one archive with KMR_LIBRARY_SOURCES")
  return join(dir, zips[0])
}
const archive = locate()
const bytes = readFileSync(archive)
const digest = data => createHash("sha256").update(data).digest("hex")
if (existsSync(archive + ".sha256")) {
  assert.equal(digest(bytes), readFileSync(archive + ".sha256","utf8").split(/\s/)[0])
}
const entries = unzipSync(bytes)
const { fragments, version } = JSON.parse(strFromU8(entries["kmr-sources.json"]))
const tests = {
  type(m) {
    const id = new m.SymbolId("m", "A")
    assert.equal(id.toString(), "SymbolId(module=m, key=A)")
    assert.equal(new m.NameQuery("Ma", true).matches("Main"), true)
    assert.equal(m.StarProjection.toString(), "*")
  },
  model(m) {
    const link = new m.LinkName("lib", "hello", ["world"], "type", "test")
    assert.equal(link.symbol().key, "5:hello5:world4:type4:test0:")
    assert.equal(new m.Diagnostic("note", false).span, null)
    assert.throws(() => new m.LinkName("  ", "pkg", [], "type", "test"))
  },
  analysis(m) {
    const graph = new Map([["a", ["b", "external"]], ["b", ["a"]]])
    const closure = m.dependencyClosure(["a"], graph)
    assert.deepEqual([...closure.included], ["a","b"])
    assert.deepEqual([...closure.external], ["external"])
  },
  content(m) {
    const slot = new m.ContentSlot("body", m.ContentKind.BUILDER, "T", true)
    const shape = new m.ContentShape([slot], new Set())
    assert.equal(shape.direct, slot)
    assert.throws(() => shape.bind(new Set(), []), /Missing required content/)
    assert.deepEqual(shape.bind(new Set(), [["body",42]]), [[slot,42]])
  },
  expression(m) {
    const value = new m.Argument(m.StarProjection)
    assert.equal(new m.Expression.Value(value).argument, value)
    assert.equal(new m.Expression.Access("tag").receiver, null)
  },
  flow(m) {
    const body = new m.FlowBody([[], [0]], 0, 1)
    const graph = new m.InvocationGraph()
    const frame = graph.root(body)
    assert.equal(frame.invoke(0, 1, body).point(1), 3)
    assert.equal(graph.size, 4)
    assert.deepEqual(graph.points(new Map()).map(p => p.predecessors), [[],[3],[0],[2]])
  },
  lookup(m) {
    const index = new m.LookupIndex()
    const a = new m.LookupName("pkg", "key")
    const b = new m.LookupName("pkg", "key")
    index.replace("a.kt", [a])
    assert.deepEqual([...index.users([b])], ["a.kt"])
    index.remove("a.kt")
    assert.equal(index.users([a]).size, 0)
  },
  incremental(m) {
    const delta = m.SourceChanges.Companion.compare(
      new Map([["a", "before"], ["b","old"]]), new Map([["a", "after"], ["c","new"]]))
    assert.deepEqual([...delta.modified], ["a"])
    assert.deepEqual([...delta.removed], ["b"])
    assert.deepEqual([...delta.added], ["c"])
    assert.deepEqual([...delta.changed].sort(), ["a","b","c"])
  },
  symbols(m) {
    const id = new m.SymbolId("lib", "x")
    const symbol = new m.KSymbol(id, "x", "property")
    const use = new m.SymbolUsage(id, new m.Span("f", 0, 1), "x")
    const snapshot = new m.SymbolSnapshot(1n, [symbol], [], [], [use])
    assert.deepEqual(snapshot.usages(id), [use])
    assert.deepEqual(snapshot.at("f", 0), [use])
  },
  projection(m) {
    const owner = new m.LinkName("m", "pkg", [], "type", "C")
    const item = new m.ProjectedMember("size", 123, m.StarProjection)
    const scope = new m.ProjectionScope(owner, [item])
    assert.equal(scope.single("size"), 123)
    assert.equal(scope.single("missing"), null)
  },
  query(m) {
    const decl = new m.PropertyDeclaration(new m.SymbolId("lib", "alpha"), "alpha", m.StarProjection)
    const scope = m.Scope.Companion.of([new m.Binding(decl)])
    const context = new m.ResolutionContext(null, 0, [scope])
    const q = new m.EditorQueries(new m.TypeSystem())
    assert.deepEqual(q.complete("al", null, context).map(x => x.binding.name), ["alpha"])
    assert.deepEqual(q.complete("zz", null, context), [])
  },
  editing(m) {
    const doc = new m.DocumentVersion(7n, "old text")
    const edit = new m.TokenEdit(new m.Span("f", 0, 3), "old", "new")
    const preview = m.EditPreview.Companion.prepare(new Map([["f", doc]]), [edit])
    assert.equal(preview.changes.get("f"), "new text")
    preview.verify(() => doc)
    assert.throws(() => preview.verify(() => doc.copy(8n)), /Document changed/)
  },
}

function closure(name, all = new Set()) {
  if (all.has(name)) return all
  all.add(name)
  for (const dependency of fragments[name].requires) closure(dependency, all)
  return all
}
const portable = Object.keys(fragments).filter(name => !closure(name).has("sync")).sort()
assert.deepEqual(portable, Object.keys(tests).sort())
const paths = name => Object.keys(entries).filter(p => p.startsWith(fragments[name].root + "/") && p.endsWith(".kt"))
for (const name of portable) assert.ok(paths(name).length, "Empty fragment: " + name)
const all = [...new Set(portable.flatMap(paths))].sort()
assert.equal(all.length, 29)
const report = {version, sourceSha256: digest(bytes), modules: {}}
mkdirSync(output, { recursive:true })
async function build(name, files) {
  const js = compileKotlin(name, files, files.map(f => strFromU8(entries[f])), [], false)
  const path = join(output, name + ".mjs")
  writeFileSync(path, js)
  const m = await import(pathToFileURL(path))
  report.modules[name] = {files:files.length, exports:Object.keys(m).length, bytes:Buffer.byteLength(js), sha256:digest(js)}
  return m
}
for (const name of portable) {
  test("published Kotlin module: " + name, async () => {
    const files = [...closure(name)].flatMap(paths).sort()
    const m = await build(name, files)
    tests[name](m)
  })
}
test("all 29 common files in one module, repeat all behavior checks", async () => {
  const m = await build("runtime-common", all)
  for (const check of Object.values(tests)) check(m)
  assert.equal(Object.keys(report.modules).length, 13)
  writeFileSync(join(output, "results.json"), JSON.stringify(report, null, 2) + "\n")
  console.log(report.modules["runtime-common"])
})
