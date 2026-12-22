import assert from "node:assert/strict"
import test from "node:test"
import ts from "typescript"
import { publicModule } from "../tool/declarations.mjs"
import { node } from "../tool/type-ir.mjs"

const row = (key, ...fields) => ({tree:node("projection",key,node("record","",...fields))})
const exp = (name, output, inputs = []) => ({ name:"example."+name, jsExport:{name,inputs,output} })
const shape = id => node("shape",id)
const raw = "export declare function current(): jsinfer;\n"
const signature = (name, contract, params, options = {}) => ({
  ...exp(name,node("unknown")), signature:contract, plan:node("plan"),
  jsExport:{name, inputs:Array.from({length:params},() => node("missing")), output:node("unknown"), ...options}
})

test("slots resolve a cyclic row, different accessor types, null and optional fields without internal names",()=>{
  const fields = row("id",
    node("val","name",node("string")),
    node("var?","note",node("string")),
    node("var","next",node("nullable","",shape("id"))),
    node("var","rank",node("int"),node("union","",node("number"),node("string"))),
    node("var","items",node("readonlyArray","",node("nullable","undefined",node("boolean")))))
  const {types} = publicModule("",raw,{types:[fields],symbols:[exp("current",shape("id"))]})
  assert.match(types,/current\(\): CurrentResult;/)
  assert.match(types,/readonly name: string; note\?: string; next: CurrentResult \| null/)
  assert.match(types,/get rank\(\): number; set rank\(value: \(number \| string\)\)/)
  assert.match(types,/items: ReadonlyArray<boolean \| undefined>/)
  assert.doesNotMatch(types,/jsinfer|row_|Shape_|any/)
})

test("a materialized union retains its branches and the emitter never publishes hidden declarations",()=>{
  const record = (tag,key,value) => node("record","",node("val","kind",node("text",tag)),node("var",key,node(value)))
  const variants = node("union","",record("user","name","string"),record("book","id","int"))
  const projection = {tree:node("projection","common",node("record"),variants)}
  const index = {types:[projection],symbols:[exp("current",shape("common")),{name:"example.hidden",types:["common"]}]}
  const {types} = publicModule("",raw,index)
  assert.match(types,/\{ readonly kind: "user"; name: string \} \| \{ readonly kind: "book"; id: number \}/)
  assert.doesNotMatch(types,/hidden|common|jsinfer/)
})

test("generic signatures keep const parameters, conditional types and defaults, and reject extra statements",()=>{
  const contract = '<const T, K extends keyof T = keyof T>(obj: T, key?: K): K extends string ? T[K] : never'
  const symbol = signature("current",contract,2)
  const index = {types:[], symbols:[symbol]}
  const {types} = publicModule("", "export declare function current(obj: any, key?: any): jsinfer;",index)
  assert.ok(types.includes("current"+contract))
  symbol.signature = "(x: string, y: number): string; export declare const forged: boolean"
  assert.throws(()=>publicModule("",raw,index), /Invalid @JsSignature/)
  symbol.signature = "<T>(arg: T): T"
  assert.throws(()=>publicModule("",raw,index), /parameters do not match/)
})

test("a rest bridge only changes the ESM binding, even without generating a declaration", async ()=>{
  const index = { types:[], symbols:[signature("collect","<T>(n: number, ...args: T[]): T[]",2,{vararg:1})] }
  const input = "function entries(n, xs) { return xs.slice(n) }\nexport { entries as collect };\n"
  const {js,types} = publicModule(input,undefined,index)
  assert.equal(types,undefined)
  const api = await import("data:text/javascript,"+encodeURIComponent(js))
  assert.deepEqual(api.collect(1,"one","two","three"),["two","three"])
})

test("KLIB dependencies do not leak same-named projections or leave trailing delimiters",()=>{
  const lib = {types:[], symbols:[exp("current",node("string"))]}
  const js = "function current() {} export { current as current, };"
  const {js: body,types} = publicModule(js,raw+raw,null,[lib,lib])
  assert.equal(ts.createSourceFile("app.mjs",body,ts.ScriptTarget.Latest).parseDiagnostics.length,0)
  assert.match(body,/export \{\s*\}/)
  assert.doesNotMatch(types,/jsinfer|current/)
  assert.throws(()=>publicModule(js,raw,lib,[lib]),/Ambiguous jsinfer export/)
})
