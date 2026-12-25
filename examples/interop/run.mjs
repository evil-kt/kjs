import assert from "node:assert/strict"
import * as shelf from "./dist/shelf.mjs"

const [first, second] = shelf.titles()
const book = shelf.current(first)
assert.ok(book instanceof shelf.Book)
assert.equal(shelf.readField(book).value,"《海风来信》")
assert.equal(shelf.readField({id:7}).value,7)
const summary = shelf.summary(second)
assert.equal(summary.title,"《林间图鉴》")
assert.equal(summary.meta.language,"Kotlin")
assert.equal(Object.getPrototypeOf(summary),null)
assert.equal(shelf.decorate,undefined)
console.log(book.title, summary.title, summary.meta.language)
