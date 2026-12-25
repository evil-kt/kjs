import assert from "node:assert/strict"
import * as producer from "./dist/opt.mjs"
const steps=globalThis.steps=[]
const wait = ms=>new Promise(r=>setTimeout(r,ms))
const iterable=producer.rows(4)
const a=iterable[Symbol.asyncIterator]()
assert.deepEqual(steps,[])
assert.deepEqual(await a.next(),{done:false,value:1})
await wait(12)
assert.deepEqual(steps,[1])
assert.deepEqual(await a.return(9),{done:true,value:9})
assert.deepEqual(steps.splice(0),[1,"clean"])
for await(const n of iterable) if(n===2) break
assert.deepEqual(steps.splice(0),[1,2,"clean"])
const b=producer.rows(2)[Symbol.asyncIterator]()
assert.deepEqual(await Promise.all([b.next(),b.next(),b.next(),b.next()]),[1,2,undefined,undefined].map(value=>({done:!value,value})))
assert.deepEqual(steps.splice(0),[1,2,"clean"])
assert.equal((await producer.emptyRows()[Symbol.asyncIterator]().next()).done,true)
await assert.rejects(producer.rows(-1)[Symbol.asyncIterator]().next(),/upstream/)
assert.deepEqual(steps.splice(0),["clean"])
const c=iterable[Symbol.asyncIterator]()
await c.next()
await assert.rejects(c.throw(new Error("stop")),/stop/)
assert.deepEqual(steps.splice(0),[1,"clean"])
// Race a queued next() with return() while the producer is suspended.
for (let i=0;i<10;i++) {
  const active=iterable[Symbol.asyncIterator]()
  await active.next()
  const queued=active.next()
  const completion=active.return(5)
  assert.equal((await queued).done,true)
  assert.deepEqual(await completion,{done:true,value:5})
  assert.equal((await active.next()).done,true)
  assert.deepEqual(steps.splice(0),[1,"clean"])
}
assert.equal(await producer.titles(true),"Ada")
assert.equal(await producer.titles(false),"Ada,Bob")
assert.deepEqual(steps.splice(0),["closed","closed"])
assert.equal(await producer.sum(iterable),10)
assert.deepEqual(steps.splice(0),[1,2,3,4,"clean"])
let count=0
await assert.rejects(producer.sum({[Symbol.asyncIterator]() { return { next() {return Promise.reject(new Error("bad"))},return(){count++;return Promise.resolve({done:true})} } }}),/bad/)
assert.equal(count,1)
await assert.rejects(producer.sum({[Symbol.asyncIterator]() {
  return {next(){return Promise.reject("raw")}}
}}),e=>e.reason==="raw")
const iterator=producer.waitRows()[Symbol.asyncIterator]()
const pending=iterator.next()
await wait(12)
producer.stop()
await assert.rejects(pending,/cancel/i)
assert.deepEqual(steps.splice(0),["cancelled"])
assert.equal((await iterator.next()).done,true)
