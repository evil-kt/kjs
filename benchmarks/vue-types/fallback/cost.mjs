// Compare one stock declaration snapshot to constructing the extra
// declaration facts immediately afterwards. No Kotlin source or call is
// queried in this loop. Warm up twice and use seven fresh TS programs.
import { declarations, save } from "./harness.mjs"
import { facts } from "./facts.mjs"
import { encodeTree } from "../../../tool/type-ir.mjs"
import assert from "node:assert/strict"
const samples=[]
const size=t=>Buffer.byteLength(encodeTree(t))
for(let i=-2;i<7;i++){
  const start=performance.now()
  const d=await declarations()
  const baseMs=performance.now()-start
  const before=size(d.snapshot)
  const next=performance.now()
  const extra=facts(d)
  const factMs=performance.now()-next
  d.snapshot[4].push(...extra)
  const after=size(d.snapshot)
  d.compiler.dispose()
  if(i>=0)samples.push({baseMs,factMs,before,after})
}
const median=key=>samples.map(v=>v[key]).sort((a,b)=>a-b)[3]
const stats=Object.fromEntries(Object.keys(samples[0]).map(k=>[k,Number(median(k).toFixed(1))]))
assert.ok(samples.every(x=>x.before===stats.before&&x.after===stats.after))
console.log("Uncompressed UTF-8 payload, excluding checksum; fresh TS programs",stats)
save("cost.json",{stats,samples})
