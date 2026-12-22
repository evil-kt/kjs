import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { unzipSync, zipSync } from "fflate"
import { projectionEntry } from "../lib/packages.js"
import { embedProjections, projectionLibraries, snapshotLibrary } from "../tool/klib.mjs"
import { version } from "../tool/type-ir.mjs"

const digest = bytes => createHash("sha256").update(bytes).digest("hex")
const id = "row_" + "ab".repeat(12)
const row = ["projection",id,["record","",["var","n",["int",""]]]]
const rule = ["plan",version,["definitions","",["definition","/path/to/lib.d.ts:1:1:T",["generics",""],["string",""]]],
  ["binding","__signature",["signature","/producer/__kjs_call__.ts:1:1",["generics",""],["params",""],["ref","/path/to/lib.d.ts:1:1:T"]]]]
const symbol = { name:"pkg.row", kind:"function", parameters:[], result:id, types:[id] }
const fn = { name:"pkg.get", kind:"function", parameters:[], result:"dev.kjs.jsinfer", types:[],
  signature:"(): string", plan:rule }

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "klib-index-"))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  return (module = "main", options = {}, libs = []) => {
    const file = join(root,module + ".klib")
    const manifest = "unique_name=" + module + "\nbuiltins_platform=JS\n"
    writeFileSync(file, zipSync({ "default/manifest":Buffer.from(manifest), "default/ir/types.knt":Buffer.from("unchanged") }))
    const draft = join(root,"draft.json")
    writeFileSync(draft,JSON.stringify({ irVersion:version,symbols:[symbol,fn],types:[row],references:[], ...options }))
    embedProjections(file,draft,module,libs)
    return file
  }
}
function change(file, edit, reseal = false) {
  const archive = unzipSync(readFileSync(file))
  const index = JSON.parse(Buffer.from(archive[projectionEntry]).toString())
  if (edit) {
    edit(index)
    archive[projectionEntry] = Buffer.from(JSON.stringify(index))
    if (reseal) archive["default/manifest"] = Buffer.from(Buffer.from(archive["default/manifest"]).toString()
      .replace(/kjs_projection_sha256=.*/, "kjs_projection_sha256=" + digest(archive[projectionEntry])))
  } else delete archive[projectionEntry]
  writeFileSync(file, zipSync(archive))
}

test("KLIB projection tables relocate references without changing Kotlin IR", t => {
  const file = fixture(t)()
  const [lib] = projectionLibraries([file])
  assert.equal(lib.format,2)
  assert.equal(Buffer.from(unzipSync(readFileSync(file))["default/ir/types.knt"]).toString(),"unchanged")
  assert.doesNotMatch(JSON.stringify(lib), /__kjs_call__|lib\.d\.ts/)
  const plan = lib.symbols[1].plan
  assert.equal(plan[2][2][1], plan[3][2][4][1])
  assert.deepEqual(snapshotLibrary(lib), ["library","main",row,["rule",fn.name,["contract",fn.signature],plan]])
})

test("a private brand stays local while the other KLIB declarations remain usable", t => {
  const scoped = structuredClone(fn)
  scoped.plan[2][2][3] = ["privateBrand","/local/project/types.d.ts:3:1"]
  const file = fixture(t)("one", { symbols:[symbol,scoped] })
  const [lib] = projectionLibraries([file])
  assert.doesNotMatch(JSON.stringify(lib), /local\/project/)
  assert.deepEqual(lib.types[0].tree, row)
  const blocked = snapshotLibrary(lib)[3][3]
  assert.equal(blocked[0], "invalid")
  assert.match(blocked[1], /original TS brand.*pkg.get/)
})

test("a stripped, corrupt, incompatible or internally stale KLIB index is not a dynamic fallback", t => {
  const pack = fixture(t)
  for (const [name, edit, reseal, reason] of [
    ["stripped",null,false,/Missing kjs projection index/],
    ["tampered",d => { d.types = [] },false,/checksum mismatch/],
    ["old",d => { d.irVersion = "kjs-ts-old" },true,/expected projection format/],
    ["wrong",d => { d.module = "other" },true,/module wrong/],
    ["stale",d => { d.symbols[0].result = "dynamic" },true,/stale projection stale\/function\/pkg.row/],
    ["lost",d => { d.types = [] },true,/missing row_.*pkg.row/],
    ["future",d => { d.format = 3 },true,/expected projection format/]
  ]) {
    const file = pack(name)
    change(file,edit,reseal)
    assert.throws(() => projectionLibraries([file]), reason)
  }
})

test("module references require the original shape owner and declaration digest", t => {
  const pack = fixture(t)
  const upstream = pack("one")
  const reexport = pack("bridge", { types:[],references:[id] },projectionLibraries([upstream]))
  assert.equal(projectionLibraries([upstream,reexport]).length,2)
  const other = pack("other")
  assert.throws(() => projectionLibraries([other,reexport]), /Missing or stale.*one\.row_.*bridge/)
  assert.throws(() => projectionLibraries([upstream,other]), /Conflicting projection/)
  const changed = pack("one",{types:[["projection",id,["record","",["var","n",["string",""]]]]]})
  assert.throws(() => projectionLibraries([changed,reexport]), /Missing or stale.*one\.row_.*bridge/)
})

test("a v1 class-backed dependency remains readable", t => {
  const legacy = "Shape_" + "ba".repeat(12)
  const file = fixture(t)("legacy",{ symbols:[{...symbol,types:[legacy],result:legacy}],
    types:[["projection",legacy,row[2]]] })
  change(file, d => { d.format = 1 }, true)
  assert.equal(projectionLibraries([file])[0].types[0].id,legacy)
})
