import assert from "node:assert/strict"
import { demo, edit } from "./dist/store.mjs"

const books = demo()
assert(Array.isArray(books) && books instanceof Array)
assert.deepEqual(JSON.parse(JSON.stringify(books)),[{id:4,title:"kjs"}])
assert.equal(edit(books[0]),books[0])
assert.equal(books[0].title,"KJS")
assert.equal(books.map(row=>row.title).constructor,Array)
console.log(JSON.stringify(books))
