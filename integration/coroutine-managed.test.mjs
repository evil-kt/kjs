import assert from "node:assert/strict"
import { existsSync, lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { inspectLibrary } from "../lib/packages.js"
import { provision } from "../lib/toolchain.js"
import { compileProject } from "../tool/compile.mjs"
import { openIdeaProject } from "../tool/idea.mjs"
import { setup, environmentsAt } from "../tool/index.mjs"
import { run, temp, write } from "./coroutine-fixture.mjs"

test("managed coroutines reach KLIB dependents and IDEA without npm packages",async t=>{
  const root=temp(t)
  const put=(file,value)=>write(join(root,file),value)
  const pkg=put("package.json",{name:"managed",private:true,type:"module"})
  const original=readFileSync(pkg)
  put("kotlin.json",[
    {name:"worker",include:["worker/*.kt"],platform:"kotlin",coroutines:true,dependencies:[],output:{type:"klib"}},
    {name:"app",include:["app/*.kt"],platform:"browser",dependsOn:["worker"],output:{type:"library",dir:"dist"}},
    {name:"other",include:["other/*.kt"],platform:"kotlin",coroutines:false}
  ])
  put("worker/Jobs.kt",`package worker
    import dev.kjs.coroutines.JsTaskScope
    import kotlinx.coroutines.*
    fun scope() = JsTaskScope()
    fun dispatcher() = Dispatchers.Default
  `)
  put("app/Main.kt",`import worker.*
    import kotlinx.coroutines.*
    suspend fun testJob(): Boolean {
        val owner = scope()
        val job = owner.launch { delay(10000) }
        owner.dispose()
        job.join()
        return job.isCancelled && dispatcher() === Dispatchers.Default
    }
  `)
  put("other/Basic.kt","suspend fun basic() = 1")
  const [worker,,other]=environmentsAt(root)
  const tools=await setup(root,{env:"app",prefetchOnly:true})
  const disabled=await provision(other.tools)
  const adapter=await provision({...worker.tools,projection:false})
  assert.equal(disabled.coroutineLibs,undefined)
  assert.equal(tools.coroutineLibs.length,4)
  assert.deepEqual(tools.coroutineLibs,adapter.coroutineLibs)
  for (const lib of tools.coroutineLibs) {
    assert.equal(tools.classpath.filter(path=>inspectLibrary(path).module===lib.module).length,1)
    assert.ok(!disabled.classpath.includes(lib.path))
  }
  assert.equal(adapter.classpath.filter(f=>f.endsWith("/dev.kjs.runtime.klib")).length,1)
  await compileProject(root)
  assert.equal((await compileProject(root)).changed,false)
  run(root,`import assert from "node:assert/strict"
    import {testJob} from "./dist/app.mjs"
    assert.equal(await testJob(),true)`)
  let models
  const session=await openIdeaProject(root,event=>{ if (event.event==="model") models=event.models })
  try {
    assert.equal(models.length,3)
    for (const model of models) for (const lib of tools.coroutineLibs) {
      assert.equal(model.libraries.filter(path=>path===lib.path).length,model.module==="other"?0:1)
    }
  } finally {await session.close()}
  assert.deepEqual(readFileSync(pkg),original)
  assert.ok(lstatSync(join(root,"node_modules/@evil-kt/stdlib")).isSymbolicLink())
  assert.ok(!existsSync(join(root,"node_modules/@evil-kt/coroutines")))
  assert.ok(!existsSync(join(root,"package-lock.json")))
})
