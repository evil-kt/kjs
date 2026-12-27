import assert from "node:assert/strict"
import {mkdirSync,symlinkSync} from "node:fs"
import {join} from "node:path"
import {pathToFileURL} from "node:url"
import test from "node:test"
import {build} from "vite"
import {fixture,temp,tsCheck} from "./coroutine-fixture.mjs"

test("typed Vue events and synchronous watchers cross Kotlin exactly once",async t=>{
  const app=fixture(temp(t),"events")
  app.put("src/Events.kt",`
fun selected(source: () -> String, emit: (String) -> String) = emit(source())
suspend fun load(id: String, callback: suspend (String) -> String) = callback(id)
suspend fun notify(id: String, callback: suspend (String) -> Unit) {
    check(callback(id) === Unit)
}
fun optional(enabled: Boolean): Unit? = if (enabled) Unit else null
fun boxedUnit(): Any = Unit
`)
  await app.compile()
  const modules=join(app.root,"node_modules")
  mkdirSync(modules,{recursive:true})
  symlinkSync(join(import.meta.dirname,"../node_modules/vue"),join(modules,"vue"),"junction")
  const file=app.put("consumer.mts",`
import {createRenderer,defineComponent,h,ref,watch} from "vue"
import * as kotlin from "./dist/events.mjs"
export {kotlin}
export async function exercise(useKotlin:boolean) {
  const trace:string[]=[]
  const fail=new Error("event")
  const host={
    name:"host",
    select(s:string) {
      trace.push(this.name+":select:"+arguments.length)
      return s+"!"
    },
    async load(s:string) {
      trace.push(this.name+":load:"+arguments.length)
      await Promise.resolve()
      if(s==="bad")throw fail
      return s.toUpperCase()
    }
  }
  const read=()=>{trace.push("read");return "title"}
  const select=host.select.bind(host)
  const load=host.load.bind(host)
  const result=useKotlin?kotlin.selected(read,select):select(read())
  // An in-memory renderer exercises Vue's own setup/emit dispatch without a DOM shim.
  const renderer=createRenderer<object,object>({
    patchProp(){},insert(){},remove(){},createElement:()=>({}),createText:()=>({}),
    createComment:()=>({}),setText(){},setElementText(){},parentNode:()=>null,nextSibling:()=>null
  })
  const child=defineComponent({emits:{selected:(s:string)=>true},setup(_,ctx){
    const emit=(s:string)=>{ctx.emit("selected",s);return s}
    if(useKotlin)kotlin.selected(read,emit)
    else emit(read())
    return ()=>null
  }})
  const parent=renderer.createApp({render:()=>h(child,{onSelected:(s:string)=>trace.push("event:"+s)})})
  parent.mount({})
  parent.unmount()
  let thrown=false
  const raise=()=>{throw fail}
  try { if(useKotlin)kotlin.selected(read,raise);else raiseAfter(read()) }
  catch(error){thrown=error===fail}
  function raiseAfter(s:string):never{return raise()}
  const text=await (useKotlin?kotlin.load(result,load):load(result))
  let rejected=false
  try {await (useKotlin?kotlin.load("bad",load):load("bad"))}catch(error){rejected=error===fail}
  const source=ref("initial")
  const observed:Promise<void>[]=[]
  const stop=watch(source,id=>{
    // This watcher does not await the event. Its owner handles rejection.
    const action=async function(s:string) {
      trace.push("watch:"+s+":"+arguments.length)
      if(s==="bad")throw fail
    }
    const task:Promise<void>=useKotlin?kotlin.notify(id,action):action(id)
    observed.push(task.then(value=>{ trace.push("done:"+String(value)) },
      error=>{if(error!==fail)throw error;trace.push("caught")}))
  },{flush:"sync"})
  source.value="ok"
  source.value="bad"
  stop()
  source.value="ignored"
  await Promise.all(observed)
  return {trace,text,thrown,rejected}
}
if(false) {
  // @ts-expect-error wrong event payload
  kotlin.notify("x",async (n:number)=>{})
}
`)
  tsCheck(file)
  await build({root:app.root,configFile:false,logLevel:"silent",build:{
    outDir:"browser",target:"es2022",lib:{entry:file,formats:["es"],fileName:()=>"events.mjs"}
  }})
  const {kotlin,exercise}=await import(pathToFileURL(join(app.root,"browser/events.mjs")))
  const expected=await exercise(false)
  assert.equal(expected.thrown,true)
  assert.equal(expected.rejected,true)
  assert.equal(expected.text,"TITLE!")
  assert.deepEqual(expected.trace,["read","host:select:1","read","event:title","read","host:load:1","host:load:1",
    "watch:ok:1","watch:bad:1","done:undefined","caught"])
  assert.deepEqual(await exercise(true),expected)
  assert.equal(kotlin.optional(false),null)
  assert.equal(kotlin.optional(true),kotlin.boxedUnit())
})
