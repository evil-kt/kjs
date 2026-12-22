import assert from "node:assert/strict"
import { run } from "./dist/consumer.mjs"

const result = run()
assert.equal(result, "Ada/4 KJS/7")
console.log(result)
