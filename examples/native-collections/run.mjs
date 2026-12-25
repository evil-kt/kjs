import assert from "node:assert/strict"
import {defaults, labels, languages, pageCounts, readingList} from "./dist/collections.mjs"

const counts = pageCounts()
const tags = labels()
assert(counts instanceof Map && tags instanceof Set)
assert.equal(counts.set("js", 90), counts)
assert.equal(tags.add("javascript"), tags)
assert.equal(counts.get("kt"), 120)
assert.deepEqual([...tags], ["kotlin", "javascript"])
assert.equal(defaults().get("kt"), "Kotlin")
assert(languages().has("javascript"))

const shelf = readingList()
assert(shelf instanceof Map)
assert.deepEqual([...shelf.values()].map(book => book.title), ["Kotlin (120)", "JavaScript (90)"])
console.table([...shelf.values()])

