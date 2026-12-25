import assert from "node:assert/strict"
import {echo,findBook,listen,saveAll,titles,visitBook} from "./dist/books.mjs"

assert.equal(await findBook(0),null)
assert.equal((await findBook(1)).author.name,"Ada")
const visited=[]
const result=await visitBook(1,async (...args)=>{
  assert.equal(args.length,1)
  await Promise.resolve()
  visited.push(args[0].title)
})
assert.equal(result,undefined)
assert.deepEqual(visited,["Kotlin"])

// Control the last suspension. The callback resumes Kotlin in one turn,
// so await must continue before a second, nested microtask.
const started=Promise.withResolvers(), complete=Promise.withResolvers()
const visit=visitBook(2,book=>{
  started.resolve(book.title)
  return complete.promise
})
assert.equal(await started.promise,"JavaScript")
const order=[]
complete.resolve()
queueMicrotask(()=>{
  order.push("first")
  queueMicrotask(()=>order.push("second"))
})
assert.equal(await visit,undefined)
order.push("visited")
await Promise.resolve()
assert.deepEqual(order,["first","visited","second"])

await assert.rejects(findBook(99),/Book not found/)
assert.equal(await echo(Promise.resolve("ok")),"ok")
assert.deepEqual(await listen(),["Kotlin","Kotlin by Ada","JavaScript"])
assert.deepEqual(await Promise.all(saveAll()),["Kotlin by Ada","JavaScript by Ada"])
console.log(await titles())
