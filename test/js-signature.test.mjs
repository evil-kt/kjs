import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createInference, signatureDeclaration } from "../tool/infer.mjs"

const contract = readFileSync(new URL("../examples/kvue-jso/src/Jso.kt", import.meta.url), "utf8").split('"""')[1]
const pair = (left, right) => ({ type: "pair", left, right })
const ref = shape => ({ type: shape[1] })

function service(t) {
  const checker = createInference("")
  t.after(() => checker.dispose())
  return checker
}

test("a call signature projects independent writable shapes and carries nested Kotlin Int", t => {
  const { infer, rows } = service(t)
  const make = (...args) => infer("anyFactory", args, contract).type
  const city = make(pair("name", "Shanghai"), pair("zip", { type: "int" }))
  const address = make(pair("city", ref(city)))
  const user = make(pair("address", ref(address)), pair("active", true))
  assert.deepEqual(city[2], [["name", ["var", ["String"]]], ["zip", ["var", ["Int"]]]])
  assert.deepEqual(user[2], [["active", ["var", ["Boolean"]]], ["address", ["var", address]]])
  const second = make(pair("age", 1))
  assert.notEqual(second[1], user[1])
  assert.equal(make(pair("active", false), pair("address", ref(address)))[1], user[1])
  assert.deepEqual(rows.get(address[1]).fields,[["city",["var",city]]])
  assert.deepEqual(rows.get(city[1]).fields[1],["zip",["var",["Int"]]])
  const pick = "<T, K extends keyof T>(target: T, key: K): T[K]"
  assert.deepEqual(infer("pick",[ref(city),"zip"],pick).type, ["Int"])
  assert.match(infer("pick",[ref(city),"missing"],pick).error, /TS2345/)
})

test("changing just the signature changes the cache identity and retains readonly fields", t => {
  const { infer, rows } = service(t)
  const box = type => infer("wrap", ["x"], `<T>(value: T): ${type}`).type
  const writable = box("{item: T}")
  const frozen = box("Readonly<{item: T}>")
  assert.notEqual(frozen[1], writable[1])
  assert.deepEqual(frozen[2], [["item", ["String"]]])
  assert.deepEqual(box("{newKey: T}")[2], [["newKey", ["var", ["String"]]]])
  assert.deepEqual(rows.get(frozen[1]).fields,[["item",["String"]]])
  assert.deepEqual(rows.get(writable[1]).fields,[["item",["var",["String"]]]])
})

test("invalid signatures, dynamic keys and incompatible pairs never produce a guessed shape", t => {
  const { infer } = service(t)
  assert.throws(() => infer("f", [], "(): string; const injected = 0"), /Invalid @JsSignature/)
  assert.throws(() => infer("f", [], "() => string"), /Invalid @JsSignature/)
  assert.match(infer("f", [pair({type:"string"}, 1)], contract).error, /Cannot project/)
  assert.match(infer("f", [pair(12, 1)], contract).error, /TS\d+/)
  assert.match(infer("f", [pair("foo", 1), pair("foo", "a")], contract).error, /Cannot project/)
})

test("a structural overload set remains closed and validates every call signature",t=>{
  const {infer}=service(t)
  const both="{ (x:number): string; (x:string): number }"
  assert.deepEqual(infer("read",[1],both).type,["String"])
  assert.deepEqual(infer("read",["s"],both).type,["Double"])
  assert.match(infer("read",[true],both).error,/TS2769/)
  for (const bad of ["{(x:number):string; other:number}","{(x:number):string};type X=never","{():void; new(): object}"])
    assert.throws(()=>infer("read",[],bad),/Invalid @JsSignature/)
})

test("external call contracts accept only named npm exports",()=>{
  assert.equal(signatureDeclaration("typeof import('@scope/pkg/api').fn"),
    'declare const __signature: typeof import("@scope/pkg/api").fn;\n')
  for(const invalid of ["typeof import('../file').fn","typeof import('lib').fn; foo()",
    "typeof import('lib').fn.member","typeof import('lib').fn | any"])
    assert.throws(()=>signatureDeclaration(invalid),/Invalid @JsSignature/)
})
