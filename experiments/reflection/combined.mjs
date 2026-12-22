// Run the shipping kjs projection plugin and the experimental reflection
// pass in one compilation, on the same unexported Kotlin class.
import assert from "node:assert/strict"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { isProxy, toRaw } from "vue"
import { compilePlugin } from "../../lib/kotlin.js"
import { provision } from "../../lib/toolchain.js"
import { generate } from "../../tool/api.mjs"
import { compileWithInference } from "../../tool/compiler.mjs"

const root=import.meta.dirname
const tools=await provision({kotlin:process.env.KJS_REFLECT_KOTLIN})
const base=resolve(root,"../../.kjs/reflection-combined-"+tools.kotlinVersion)
const plugin=join(base,"plugin")
const service=join(plugin,"META-INF/services")
mkdirSync(service,{recursive:true})
await compilePlugin(join(root,"plugin"),plugin,tools)
writeFileSync(join(service,"org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar"),
  "dev.kjs.reflection.compiler.ReflectionRegistrar\n")
const npm={vue:{package:"vue",exports:["ref","computed","effect","stop"]}}
const api=generate(join(base,"empty.ts"),npm,{empty:true})
api.context={...api.context,npm,fallback:"error"}
const bindings=join(base,"Vue.kt")
writeFileSync(bindings,api.npm.get("vue"))
api.files=[bindings]
const sources=["sample/Signals.kt","runtime/Reflect.kt","runtime/Runtime.kt"].map(s=>join(root,s))
for(const mode of ["shared"]){
  process.env.KJS_REFLECT_MODE="marked"
  const work=join(base,mode)
  const out=join(work,"out")
  mkdirSync(work,{recursive:true})
  const trace=join(work,"trace.tsv")
  writeFileSync(trace,"")
  process.env.KJS_INFERENCE_TRACE=trace
  await compileWithInference(api,sources,"combined",work,out,{tools,plugins:[plugin],kind:"library"})
  const module=await import(pathToFileURL(join(out,"combined.mjs")))
  assert.equal(module.Reading,undefined)
  const m=module.kModuleMetadata.get()
  const name="demo.Reading"
  const item=m.constructBy(name,{title:"Metro"})
  const state=module.observeReading(item)
  assert.ok(isProxy(state.proxy))
  assert.equal(toRaw(state.proxy),item)
  assert.equal(m.nameOf(state.proxy),name)
  assert.equal(state.read(),"Shelf/Metro/1")
  assert.equal(state.count(),1)
  m.set(item,"copies",2)
  assert.equal(m.get(state.proxy,"copies"),2)
  assert.equal(state.count(),1)
  m.set(state.proxy,"copies",5)
  assert.equal(state.count(),2)
  assert.equal(state.read(),"Shelf/Metro/5")
  assert.equal(m.callBy(item,"label",{prefix:"Raw"}),"Raw/Metro/5")
  state.close()
  m.set(state.proxy,"copies",7)
  assert.equal(state.count(),2)
  assert.equal(m.get(item,"copies"),7)
  const events=readFileSync(trace,"utf8").trim().split("\n").map(l=>l.split("\t"))
  const first=events.filter(([stage,route])=>stage==="resolve"&&route!=="cache")
  for (const fn of npm.vue.exports)assert.ok(first.some(e=>e[2]==="vue."+fn),fn)
  assert.ok(first.every(e=>e[1]==="local"||e[1]==="prepared"))
  assert.ok(events.every(e=>e[0]==="resolve"))
  console.log("[combined]",tools.kotlinVersion,mode,"same root, raw 1, proxy 2, stopped 2; local Vue checks",first.length)
}
