import assert from "node:assert/strict"
import test from "node:test"
import { extractHeader, renderBindings } from "../lib/bindings.js"

const project = { module: "app", kotlinPackage: "demo", bindings: { "api.ts": "demo.api" } }

test("isolated TS header keeps a Kotlin type reference even before linking", () => {
  const header = extractHeader("api.ts", `
    import { create, type User as Person } from "./app.mjs"
    export function make(): Person { return create() }
  `)
  const kotlin = renderBindings(project, "api.ts", header).external
  assert.match(kotlin, /external fun make\(\): demo\.User/)
  assert.doesNotMatch(kotlin, /external class|dynamic/)
})

test("a return type that needs cross-module inference fails with a TS diagnostic", () => {
  assert.throws(() => extractHeader("api.ts", `
    import { even } from "./app.mjs"
    export function odd(n: number) { return n === 0 ? false : even(n - 1) }
  `), /TS9007/)
})

test("unknown types, arbitrary unions and default exports never silently become dynamic", () => {
  for (const header of [
    "export declare function f(): any",
    "export declare function f(): A",
    "export declare function f(): number | string",
    "export default function f(): boolean",
    "export declare function f<T, K extends keyof T>(x: T, k: K): T[K]",
    "export declare function f(...x: number[]): void",
  ]) {
    assert.throws(() => renderBindings(project, "api.ts", header), /api\.d\.ts:\d+:\d+/)
  }
})

test("nested ESM paths, Promise, nullable values and escaped parameter names", () => {
  const source = "utils/data.mts"
  const config = { ...project, bindings: { [source]: "demo.data" } }
  const header = extractHeader(source, `
    import type { User } from "../app.mjs"
    export async function fetchUser(when: string): Promise<User | null> { return null }
  `)
  const kt = renderBindings(config, source, header).external
  assert.match(kt, /@file:JsModule\("\.\/utils\/data\.mjs"\)/)
  assert.ok(kt.includes("external fun fetchUser(`when`: String): kotlin.js.Promise<(demo.User)?>"))
})

test("unconstrained generics survive arrays and callbacks", () => {
  const { external, helpers } = renderBindings(project, "api.ts",
    "export declare function map<T, R>(xs: T[], f: (x: T) => R): R[]")
  assert.match(external, /external fun <T, R> map\(xs: Array<T>, f: \(x: T\) -> R\): Array<R>/)
  assert.equal(helpers, "")
})

test("TS evaluates mapped, indexed and conditional types and shares one key class", () => {
  const header = extractHeader("api.ts", `
    interface Source { id: number; active?: boolean; title: string }
    export type View = Readonly<Pick<Source, "title" | "id">>
    type Unwrap<T> = T extends Promise<infer U> ? U : T
    export function title(r: View): Unwrap<Promise<View["title"]>> { return r.title }
    export function id(r: View): View["id"] { return r.id }
    export function get<K extends keyof View>(r: View, k: K): View[K] { return r[k] }
    export function again<P extends keyof View>(key: P, r: View): View[P] { return r[key] }
  `)
  const { external, helpers } = renderBindings(project, "api.ts", header)
  assert.match(external, /external interface View \{/)
  assert.match(external, /val title: String/)
  assert.match(external, /val id: Double/)
  assert.match(external, /fun title\(r: View\): String/)
  assert.match(external, /fun id\(r: View\): Double/)
  assert.match(external, /fun <V> get\(r: View, k: ViewKey<V>\): V/)
  assert.match(external, /fun <V> again\(key: ViewKey<V>, r: View\): V/)
  assert.equal(helpers.match(/value class ViewKey/g)?.length, 1)
  assert.match(helpers, /ViewKey<Double>\("id"\)/)
  assert.match(helpers, /ViewKey<String>\("title"\)/)
  assert.doesNotMatch(helpers + external, /active|Source|dynamic|unsafeCast/)
})

test("open key sets and optional or unresolved shapes fail before Kotlin compilation", () => {
  const get = "export declare function read<K extends keyof Row>(row: Row, k: K): Row[K]"
  for (const record of ["Record<string, number>", "Partial<{ id: number }>", "{ id: any }", "{ id: number | undefined }"]) {
    assert.throws(() => renderBindings(project, "api.ts", `type Row = ${record}; ${get}`),
      /Cannot project|Optional property/)
  }
  assert.throws(() => renderBindings(project, "api.ts",
    'import type { User } from "./app.mjs"; type Row = Pick<User, "name">; ' + get), /self-contained/)
  assert.throws(() => renderBindings(project, "api.ts",
    'export declare function open<T>(x: T): T extends string ? number : boolean'), /Unsupported boundary type/)
})
