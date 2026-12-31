import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { dumpIr } from "../build/full/kjs-kmr.mjs"

assert.equal(typeof WebAssembly,"undefined","Use --no-expose-wasm")
process.env.KJS_TEST_KMR_FULL="1"
await import("./cli.test.mjs")
await import("./published.mjs")

test("all generated programs match the Wasm seed", () => {
  const load = dir=>JSON.parse(readFileSync(new URL("../build/"+dir+"/results.json", import.meta.url)))
  const full=load("verification-full")
  const seed=load("verification")
  assert.equal(full.sourceSha256,seed.sourceSha256)
  assert.deepEqual(full.modules,seed.modules)
})
test("the standalone Common Kotlin frontend builds typed IR", () => {
  const result=dumpIr("sample",["A.kt","B.kt"],["fun answer() = twice(21)","fun twice(n:Int)=n*2"])
  assert.match(result,/FUN name:answer .*returnType:kotlin.Int/)
  assert.match(result,/CALL .*twice/)
})
