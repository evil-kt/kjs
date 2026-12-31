import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"

assert.equal(typeof WebAssembly, "undefined", "Use node --no-expose-wasm to verify the JS distribution")
await import("./archive.mjs")
await import("./cli.test.mjs")
await import("./published.mjs")

test("the JS compiler emits the same programs as the Wasm seed", () => {
  const load = folder => JSON.parse(readFileSync(new URL("../build/" + folder + "/results.json", import.meta.url)))
  const js = load("verification-js")
  const seed = load("verification")
  assert.equal(js.sourceSha256, seed.sourceSha256)
  assert.deepEqual(js.modules, seed.modules)
})
