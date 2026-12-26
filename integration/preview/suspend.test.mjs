import test from "node:test"
import assert from "node:assert/strict"
import { consumer } from "./consumer.mjs"

test("PRE-04 suspend exports return Promise<void> and invoke JS callbacks without a continuation",t=>{
  const {path,write,read,install,kjs,run}=consumer(t,{dependencies:{typescript:"6.0.3"}})
  write("kotlin.json",{platform:["kotlin","es"],coroutines:true,output:{dir:"dist"}})
  write("src/Callback.kt",`suspend fun saved(): Unit = Unit
suspend fun visit(fn:suspend (String,Int)->Unit) {
    fn("title",42)
}
suspend fun inside(): Boolean = saved() === Unit`)
  install()
  kjs("compile","--offline")
  write("caller.mts",`import {saved,visit,inside} from "./dist/app.mjs"
const result:Promise<void>=visit(async (name,count)=>{
  const title:string=name
  const pages:number=count
  // @ts-expect-error numeric parameter
  const wrong:string=count
})
const finished:Promise<void>=saved()
const unit:Promise<boolean>=inside()
`)
  run(path("node_modules/.bin/tsc"),"--strict","--noEmit","--module","nodenext","--target","es2022","caller.mts")
  assert.doesNotMatch(read("dist/kotlin_app/Callback.export.d.mts"),/Continuation/)
  run("--input-type=module","-e",`import assert from "node:assert/strict"
    import {saved,visit,inside} from "./dist/app.mjs"
    let received
    const task=visit(async (...args)=>{received=args})
    assert.ok(task instanceof Promise)
    assert.equal(await task,undefined)
    assert.deepEqual(received,["title",42])
    assert.equal(await saved(),undefined)
    assert.equal(await inside(),true)`)
})
