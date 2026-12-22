import assert from "node:assert/strict"
import test from "node:test"
import { createInference } from "../experiments/query/infer.mjs"

function api(t, header) {
  const ts = createInference(header)
  t.after(() => ts.dispose())
  return ts
}

test("TypeScript chooses the overload for each literal or statically typed argument", t => {
  const { infer } = api(t, `
    export declare function parse(x: "auto"): boolean
    export declare function parse(x: string): number
    export declare function parse(x: number): string
  `)
  assert.deepEqual(infer("parse", ["auto"]).type, ["Boolean"])
  assert.deepEqual(infer("parse", [{ type: "string" }]).type, ["Double"])
  assert.deepEqual(infer("parse", [23]).type, ["String"])
  const bad = infer("parse", [false])
  assert.match(bad.error, /TS2769/)
  assert.equal(bad.path, "0")
})

test("new functions need no frontend rule, including template keys and nested records", t => {
  const { infer, rows } = api(t, `
    export declare function event<T extends string>(s: T): Record<` + '`on${Capitalize<T>}`' + `, { at: number; text: string | null }[]>
    export declare function value<T, K extends keyof T>(record: T, key: K): T[K]
  `)
  assert.equal(rows.size, 0)
  const outer = infer("event", ["loaded"])
  assert.equal(outer.type[2][0][0], "onLoaded")
  const fromRecord = infer("value", [{ type: outer.type[1] }, "onLoaded"])
  assert.deepEqual(fromRecord.type, outer.type[2][0][1][1])
  assert.deepEqual(rows.get(fromRecord.type[1][1]).fields[1], ["text",["var",["nullable",["String"]]]])
  assert.match(infer("value", [{ type: outer.type[1] }, "onDeleted"]).error, /TS2345/)
  assert.equal(infer("event", ["loaded"]), outer)
})

test("a nested argument error points to its array item, quoted values stay data", t => {
  const { infer } = api(t, `
    export declare function choose<K extends "x" | "y">(keys: K[]): K[]
    export declare function echo(s: string): string
  `)
  const bad = infer("choose", [["x", "bad"]])
  assert.match(infer("choose", [{ type: "array", item: { type: "string" } }]).error, /TS2345/)
  assert.equal(bad.path, "0.1")
  assert.match(bad.error, /TS2322/)
  assert.deepEqual(infer("echo", ['"); throw new Error("x") //\n']).type, ["String"])
})

test("explicit any, unknown and an optional property are distinct from an unsupported union", t => {
  const { infer } = api(t, `
    export declare function dangerous(): any
    export declare function variant(): string | number
    export declare function optional(): { flag?: boolean }
    export declare function unresolved<T>(): T
  `)
  assert.deepEqual(infer("dangerous", []).type, ["dynamic"])
  assert.deepEqual(infer("unresolved", []).type, ["Any"])
  assert.deepEqual(infer("optional", []).type[2], [["flag", ["var?", ["Boolean"]]]])
  assert.match(infer("variant", []).error, /Cannot project/)
})

test("context before Kotlin body and TS result after the body stay separate", t => {
  const { infer } = api(t, `
    interface Row { id: number; text: string; hidden: boolean }
    export declare function select<K extends keyof Row, R>(cols: K[], f: (r: Pick<Row, K>) => R): R[]
    export declare function test<T>(xs: T[], predicate: (x: T) => boolean): T[]
  `)
  const ctx = infer("select", [["text", "id"], {type: "lambda"}]).type
  assert.equal(ctx[0], "context")
  const [index, [row]] = ctx[1][0]
  assert.equal(index, 1)
  assert.deepEqual(row[2].map(([key]) => key), ["id", "text"])
  const mapper = {type: "function", params: [{type: row[1]}], result: {type: "string"}}
  assert.deepEqual(infer("select", [["text", "id"], mapper]).type, ["array", ["String"]])
  const predicate = {type: "function", params: [{type: "number"}], result: {type: "string"}}
  assert.match(infer("test", [[1, 2], predicate]).error, /TS2345.*boolean/)
})

test("member calls resolve against the receiver, even with the same method name", t => {
  const { infer, rows } = api(t, `
    export declare function reader(): { fetch<K extends string>(key: K): Record<K, number> }
    export declare function other(): { fetch(n: number): boolean }
  `)
  const first = infer("reader", []).type[1]
  const second = infer("other", []).type[1]
  assert.notEqual(first, second)
  assert.deepEqual(infer(first + ".fetch", ["depth"]).type[2], [["depth", ["var", ["Double"]]]])
  assert.deepEqual(infer(second + ".fetch", [3]).type, ["Boolean"])
  assert.match(infer(second + ".fetch", ["bad"]).error, /TS2345/)
  assert.deepEqual(rows.get(first).fields,[["fetch",["method",1]]])
})

test("npm import resolves Vue's own declarations and preserves its ref brand", t => {
  const { infer } = api(t, 'export * as vue from "vue"')
  const r = infer("vue.ref", ["alpha"]).type
  assert.deepEqual(r[2], [["value", ["var", ["String"]]]])
  assert.deepEqual(infer("vue.unref", [{ type: r[1] }]).type, ["String"])
  assert.match(infer("vue.capitalize", [2]).error, /TS2345/)
})
