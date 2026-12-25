import assert from "node:assert/strict"
import {mount} from "./dist/opt.mjs"
globalThis.handlers=new Set()
globalThis.steps=[]
globalThis.errors=[]
let stop
mount(f=>stop=f)
const notify=v=>{for(const cb of handlers) cb(v)}
const pause=async()=>new Promise(r=>setTimeout(r,24))
assert.equal(handlers.size,4)
notify("book")
await pause()
assert.deepEqual(errors,[])
assert.deepEqual(steps.sort(),["BOOK","BOOK","BOOK","sync"])
notify("bad")
await pause()
assert.deepEqual(errors,["rejected","rejected","rejected"])
notify("pending")
await pause()
assert.equal(steps.filter(x=>x==="start").length,3)
stop()
stop()
await pause()
assert.equal(steps.filter(x=>x==="finish").length,3)
assert.equal(handlers.size,0)
notify("gone")
await pause()
assert.equal(errors.length,3)
assert.equal(steps.includes("GONE"),false)
