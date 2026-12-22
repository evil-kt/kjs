import assert from "node:assert/strict"
import { profile, visits } from "./dist/objects.mjs"

const result = profile("Ada", 41)
assert.equal(visits(), 7)
assert.deepEqual(result, {
  name: "Ada", active: true, count: 42,
  address: { city: "SHANGHAI", postal: { code: "200000", verified: true } }
})
for (const object of [result, result.address, result.address.postal]) {
  assert.equal(Object.getPrototypeOf(object), Object.prototype)
}
console.log(JSON.stringify(result, null, 2))
