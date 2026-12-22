import assert from "node:assert/strict"
import { compileBatch, declarations, group, save, production } from "./harness.mjs"
import { facts } from "./facts.mjs"
const input=await declarations()
if(!production)input.snapshot[4].push(...facts(input))
input.compiler.dispose()
const ns="dev.kjs.npm.vue."
const reads=[
  ["getCurrentInstance","String?",'getCurrentInstance()?.appContext?.app?.version'],
  ["useShadowRoot","String?",'useShadowRoot()?.host?.id'],
  ["useHost","String?",'useHost()?.id'],
  ["h","Double?",'h("div", "hello").component?.uid'],
  ["createVNode","Double?",'createVNode("div").component?.uid']
].map(([name,type,expr])=>({name,invocation:"val x: "+type+" = "+ns+expr}))
const result=await compileBatch(reads,"late",input.snapshot,{mode:production?"stock":"5",live:true,emit:true})
assert.equal(result.successful.length,reads.length)
const first=group(result.events.filter(([stage])=>stage==="resolve"),e=>e[1])
assert.ok(first.expand>0&&first.member>0)
save("expansion.json",{reads,first})
console.log("Root calls stay offline, requested child projections only",first)
