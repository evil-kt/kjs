import { join } from "node:path"
import { pathToFileURL } from "node:url"
import assert from "node:assert/strict"
import * as V from "vue"
import { compileBatch, declarations, repo, source, read, save, work, production } from "./harness.mjs"
import { facts } from "./facts.mjs"

const example=read(join(repo,"examples/type-system/src/Types.kt"))
const factory=example.slice(example.indexOf("@JsSignature"),example.indexOf("@JsSignature(\"<T, K"))
assert.ok(factory.includes("fun record("))
const application=read(source("Smoke.kt")).replace("// EXAMPLE_FACTORY",()=>factory)
const input=await declarations()
if(!production)input.snapshot[4].push(...facts(input))
input.compiler.dispose()
const resultLog=await compileBatch([{name:"smoke"}],"runtime",input.snapshot,{mode:production?"stock":"5",application,emit:true})
const dir=join(work,"runtime")
const mod=await import(pathToFileURL(join(dir,"out/vueAudit.mjs")))
const result=mod.probe_smoke()
assert.equal(V.version,result.version)
assert.ok(V.isVNode(result.tree)&&V.isVNode(result.child)&&V.isVNode(result.copy))
assert.equal(result.tree.children,"hello")
assert.equal(result.tree.type,"div")
assert.equal(result.flag,V.h("div","hello").patchFlag)
assert.equal(result.child.type,"div")
assert.notEqual(result.text,result.copy)
assert.equal(result.copy.children,result.text.children)
assert.equal(result.size,1)
// Vue returns undefined outside a scope. Kotlin's ?. expression produces
// null on a missing receiver. Check both observable values separately.
assert.equal(result.scope,undefined)
assert.equal(result.scope,V.getCurrentScope())
assert.equal(result.active,null)
const scope=V.effectScope()
try {
  const inside=scope.run(()=>mod.probe_smoke())
  assert.equal(inside.scope,scope)
  assert.equal(inside.active,true)
  await inside.next
} finally { scope.stop() }
result.keyed({key:"Tab"})
assert.equal(result.key,0)
result.keyed({key:"Enter"})
assert.equal(result.key,1)
let stopped=false
result.modified({stopPropagation(){stopped=true}})
assert.ok(stopped)
assert.equal(result.click,1)
assert.equal(typeof result.next.then,"function")
await result.next
const reached=read(join(dir,"audit.tsv")).trim().split("\n").map(s=>s.split("\t"))
const apis=[...new Set(production?resultLog.events.filter(r=>r[2].startsWith("vue.")).map(r=>r[2]):
  reached.filter(r=>Number(r[4])>0).map(r=>r[0]))].sort()
assert.ok(apis.length>=9)
save("smoke.json",{apis,vue:V.version})
console.log("Real Vue runtime",V.version,apis)
