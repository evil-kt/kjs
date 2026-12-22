import assert from "node:assert/strict"
import { nextTick, toRaw, watch } from "vue"
import { mixedRows, nested, observeCounts, reactive, reactiveRows, records, signals } from "./dist/types.mjs"

const item = records()
assert.strictEqual(item.user, item.copy)
assert.equal(item.user.meta.rank, 4)
assert.deepEqual([item.rank, item.same, item.total, item.name, item.title, item.badge, item.caption],
  [4, 4, 6, "Ada", "Ada in Paris!", true, "Ada42"])
assert.equal(nested(), "demo demo ok")
assert.equal(mixedRows(), "Ada/Grace/22")
assert.equal(signals(), "Books/2/6/ready")
const counts = []
const stopCounts = observeCounts((next, previous) => counts.push([next, previous]))
await nextTick()
assert.deepEqual(counts, [[10, 4]])
stopCounts()

const { table, edit, replace, current, first } = reactiveRows()
const ages = []
const stop = watch(() => table.state.value.age, n => ages.push(n), { flush: "sync" })
assert.equal(current(), 3)
assert.strictEqual(toRaw(table.state.value), table.rows[0])
edit()
assert.equal(current(), 4)
assert.equal(first(), "Grace")
replace()
assert.strictEqual(toRaw(table.state.value), table.rows[1])
assert.equal(current(), 8)
assert.deepEqual(ages, [4, 8])
stop()

const result = reactive()
assert.equal(result.initial, "Ada/ADA")
result.state.value = "Grace"
await nextTick()
assert.equal(result.title.value, "GRACE")
assert.equal(result.change, "ada -> grace")
result.stop()
result.state.value = "Lin"
await nextTick()
assert.equal(result.change, "ada -> grace")
console.log("Verified identity, nested writes, select, recursion and Vue", result.initial, result.change)
