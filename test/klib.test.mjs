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

test("a portable invoke carries only an operation and a signature", t=>{
  const pack = fixture(t)
  const input = ["required","value",["string",""]]
  const call = ["invoke","labels:render",["context",""],["result","kotlin.Unit"],input]
  const file = pack("labels",{types:[[...row,call]]})
  assert.deepEqual(projectionLibraries([file])[0].types[0].tree[3],call)
  assert.throws(()=>pack("duplicate",{types:[[...row,[...call,input]]]}),/Invalid invoke parameter/)
  assert.throws(()=>pack("bad",{types:[[...row,[...call,["adapter","app.perform"]]]]}),/Invalid invoke parameter/)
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
    ["future",d => { d.format = 4 },true,/expected projection format/]
  ]) {
    const file = pack(name)
    change(file,edit,reseal)
    assert.throws(() => projectionLibraries([file]), reason)
  }
})

test("named projections retain argument identity and reject stale or incomplete catalogs", t=>{
  const pack=fixture(t)
  const declaration="decl_"+"12".repeat(12)
  const label=["type","Book",["module","books"],["origin",declaration]]
  const catalog=["catalog","",["definition",declaration,["generics",""],row[2],["public",""],["missing",""],["identity",id]],
    ["named",id,[...label,["path","private.module"],["constructor","private.module.Book"]],["generics",""],["ref",declaration]]]
  const types=[[...row,["application",id,label,["args",""]]]]
  const file=pack("named",{types,catalog})
  const [lib]=projectionLibraries([file])
  assert.equal(lib.format,3)
  assert.doesNotMatch(JSON.stringify(lib),/private\.module/)
  assert.deepEqual(snapshotLibrary(lib).at(-1),lib.catalog.tree)
  change(file,data=>{data.catalog.tree[2][3][1]="changed"},true)
  assert.throws(()=>projectionLibraries([file]),/invalid named TS declaration catalog/)
  assert.throws(()=>pack("absent",{types,catalog:["catalog","",catalog[3]]}),/missing named TS dependency/)
  assert.throws(()=>pack("duplicate",{types,catalog:[...catalog,catalog[2]]}),/duplicate named TS declaration/)
  assert.throws(()=>pack("unsafe",{types,catalog:[...catalog.slice(0,2),[...catalog[2],["adapter","unknown.action"]],catalog[3]]}),
    /nonportable TS declaration/)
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

test("duplicate archives load once, changed nested shapes invalidate the re-exporting symbol",t=>{
  const pack=fixture(t)
  const nested="row_"+"de".repeat(12)
  const root=["projection",id,["record","",["val","child",["shape",nested]]]]
  const build=type=>pack("books",{types:[root,["projection",nested,["record","",["val","title",[type,""]]]]]})
  const first=build("string")
  const [library]=projectionLibraries([first,first])
  assert.equal(projectionLibraries([first,first]).length,1)
  const dependent=pack("reader",{symbols:[symbol],types:[],references:[id]},[library])
  assert.equal(projectionLibraries([first,dependent]).length,2)
  const second=build("number")
  assert.throws(()=>projectionLibraries([second,dependent]),/books.*reader.*pkg.row.*reader.klib.*books.klib/)
})

test("distinct declaration tables cannot silently shadow one another's call rules",t=>{
  const pack=fixture(t)
  const left=pack("left",{symbols:[fn],types:[]})
  const rightRule=structuredClone(fn)
  rightRule.plan[2][2][3]=["number",""]
  const right=pack("right",{symbols:[rightRule],types:[]})
  assert.throws(()=>projectionLibraries([left,right]),/Conflicting TS declaration pkg.get.*right.*left/)
})

test("binary external types require a versioned origin, module and access mode",t=>{
  const pack=fixture(t)
  const type=["externalType","Ref",["module","vue"],["origin","bridge.Handle",["v1","value",["var",""]]],["int",""]]
  const data=item=>({types:[["projection",id,["record","",["val","count",item]]]]})
  assert.doesNotThrow(()=>pack("valid",data(type)))
  for(const [name,edit] of [
    ["unknown",x=>x[3][2][0]="v2"],
    ["module",x=>x[2][1]="../private"],
    ["missing",x=>x.splice(3,1)],
    ["operation",x=>x[3][2][2][0]="call"]
  ]){
    const item=structuredClone(type)
    edit(item)
    assert.throws(()=>pack(name,data(item)),/Invalid @JsType contract for Ref/)
  }
})
