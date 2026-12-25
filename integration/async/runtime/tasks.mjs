import * as helpers from "./dist/opt.mjs"
import assert from "node:assert/strict"
import {getEventListeners} from "node:events"
const pause = () => new Promise(res=>setTimeout(res,20))
const steps=globalThis.steps=[]
{
  const calls=[]
  const result=await helpers.invokeInScope(async (...args)=>{calls.push(args)})
  assert.deepEqual(calls,[["book"]])
  assert.equal(result,undefined)
}
{
 const c=new AbortController()
 assert.equal(await helpers.go(c.signal),42)
 assert.deepEqual(steps.splice(0),["start","child","end"])
 assert.equal(getEventListeners(c.signal,"abort").length,0)
 c.abort("a")
 await assert.rejects(helpers.go(c.signal), error=>error.reason==="a")
 assert.deepEqual(steps,[])
}
{
 const c=new AbortController()
 let res
 const start = new Promise(r=>res=r)
 const p=helpers.waitSignal(c.signal,s=>{res(s);return new Promise(()=>{})})
 const signal=await start
 assert.equal(signal.aborted,false)
 c.abort("b")
 await assert.rejects(p,/Aborted/)
 assert.equal(getEventListeners(c.signal,"abort").length,0)
 assert.equal(signal.aborted,true)
 assert.deepEqual(steps.splice(0),["cleanup"])
}
let dispose
const listener=helpers.listen(f=>dispose=f,msg=>steps.push(msg))
listener("done")
listener("fail")
await pause()
assert.deepEqual(steps.splice(0),["done","failed"])
listener("gone")
dispose()
dispose()
await pause()
assert.deepEqual(steps,[])
// A completed task has removed its listener. An abort arriving after that
// point must not abort a controller which is already out of scope.
for (const fail of [false,true]) {
  const c=new AbortController()
  let source
  const p=helpers.waitSignal(c.signal,s=>{
    source=s
    return fail ? Promise.reject("raw") : Promise.resolve("ok")
  })
  if (fail) await assert.rejects(p,error=>error.reason==="raw")
  else assert.equal(await p,"ok")
  c.abort()
  assert.equal(source.aborted,false)
  assert.equal(getEventListeners(c.signal,"abort").length,0)
}
assert.deepEqual(steps.splice(0),["cleanup","cleanup"])
// Abort just after the resolver fires. A cancellation handler must not
// complete the same continuation twice or leave a listener behind.
{
  const c=new AbortController()
  const p=helpers.waitSignal(c.signal,s=>new Promise(resolve=>{resolve("ok"); c.abort("race")}))
  await assert.rejects(p,error=>error.reason==="race")
  assert.equal(getEventListeners(c.signal,"abort").length,0)
  assert.deepEqual(steps.splice(0),["cleanup"])
}
// Waiting on a shared promise is cancellable with kotlinx.coroutines.await.
// It never owns the underlying request.
const {promise,resolve}=Promise.withResolvers()
const x=helpers.waitOnly(promise)
await pause()
helpers.stopTasks()
await assert.rejects(x,/cancel/i)
resolve("still usable")
assert.equal(await promise,"still usable")
