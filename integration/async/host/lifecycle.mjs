// Run as a separate Node process so the in-process application and Vite's
// module runner share this test bus but never the test runner's globals.
import assert from "node:assert/strict"
import {writeFileSync} from "node:fs"
import {join} from "node:path"
import {createServer} from "vite"
import {createRenderer, onUnmounted, nextTick} from "vue"

const root=process.cwd()
const {mount}=await import(join(root,"dist/opt.mjs"))
const renderer=createRenderer({
  createElement:()=>({}),createText:()=>({}),createComment:()=>({}),insert(){},remove(){},
  patchProp(){},setText(){},setElementText(){},parentNode(){return null},nextSibling(){return null}
})
const all=globalThis.handlers=new Set()
const steps=globalThis.steps=[]
globalThis.errors=[]
async function until(done) {
  const limit=performance.now()+5000
  while (!done()) {
    assert(performance.now()<limit,"timed out waiting for lifecycle hook")
    await new Promise(resolve=>setTimeout(resolve,5))
  }
}
function component() {
  const app=renderer.createApp({setup() {
    mount(dispose=>onUnmounted(dispose))
    return ()=>null
  }})
  app.mount({})
  return app
}
const stable=component(), saved=new Set(all), one=component()
assert.equal(all.size,8)
for (const listener of all) listener("pending")
const count=event=>steps.filter(x=>x===event).length
await until(()=>count("start")===6)
one.unmount()
await nextTick()
await until(()=>all.size===4)
assert.equal(count("finish"),3)

function write(revision) {
  writeFileSync(join(root,"entry.mjs"),`
    import {mount} from "./dist/opt.mjs"
    mount(dispose=>import.meta.hot.dispose(dispose))
    import.meta.hot.accept()
    globalThis.revision=${revision}
  `)
}
write(1)
const server=await createServer({root,configFile:false,logLevel:"error",server:{middlewareMode:true,watch:null,ws:false}})
try {
  const env=server.environments.ssr
  await env.runner.import("/entry.mjs")
  assert.equal(globalThis.revision,1)
  const previous=[...all].filter(f=>!saved.has(f))
  assert.equal(previous.length,4)
  for(const listener of previous) listener("pending")
  await until(()=>count("start")===9)
  write(2)
  const entry=await env.moduleGraph.getModuleByUrl("/entry.mjs")
  assert(entry.isSelfAccepting)
  await env.reloadModule(entry)
  await until(()=>globalThis.revision===2 && count("finish")===6)
  assert.equal(all.size,8)
  assert(previous.every(f=>!all.has(f)))
  assert([...saved].every(f=>all.has(f)))
  stable.unmount()
  await until(()=>count("finish")===9 && all.size===4)
  assert.deepEqual(globalThis.errors,[])
} finally {
  await server.close()
}
