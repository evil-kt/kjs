import test from "node:test"
import assert from "node:assert/strict"
import {createHash} from "node:crypto"
import {execFileSync} from "node:child_process"
import {gzipSync} from "node:zlib"
import {unzipSync} from "fflate"
import {cpSync,readFileSync,readdirSync} from "node:fs"
import {join} from "node:path"
import {build} from "vite"
import {packCoroutines} from "../packages/coroutines/pack.mjs"
import {kotlinJs} from "../tool/vite.mjs"
import {projectionLibraries} from "../tool/klib.mjs"
import {projectAt} from "../tool/project.mjs"
import {provision} from "../lib/toolchain.js"
import {fixture,install,run,stdlib,temp,text,tsCheck,write} from "./coroutine-fixture.mjs"

const here=join(import.meta.dirname,"async")
const pkg="@evil-kt/coroutines"
const deps={[pkg]:"*"}
test("optional structured concurrency installed from npm",async t=>{
  const root=temp(t)
  const archive=await packCoroutines(root)
  await t.test("cancellation ownership, non-Error rejection, request races and two-way streams",async ()=>{
    const app=fixture(join(root,"runtime"),"opt",deps)
    const dir=await install(app.root,pkg,archive)
    const manifest=JSON.parse(text(join(dir,"package.json")))
    assert.equal(Object.keys(manifest.kjs.integrity).length,4)
    for (const [file,hash] of Object.entries(manifest.kjs.integrity))
      assert.equal(createHash("sha256").update(readFileSync(join(dir,file))).digest("hex"),hash)
    const bridge=unzipSync(readFileSync(join(dir,"klib/dev.kjs.coroutines.klib")))
    for (const bytes of Object.values(bridge))
      assert(!Buffer.from(bytes).includes(join(import.meta.dirname,"../packages/coroutines")))
    assert(!readdirSync(dir,{recursive:true}).some(f=>/\.(jar|kt|js|mjs)$/.test(f)))
    for (const file of ["Tasks.kt","Rows.kt","rowsApi.ts"])
      cpSync(join(here,"runtime",file),join(app.root,"src",file))
    await app.compile()
    tsCheck(app.put("check.mts",`
      import {go,sum,rows} from "./dist/opt.mjs"
      const handle: Promise<number> = go(new AbortController().signal)
      const series: AsyncIterable<number> = rows(2)
      for await (const value of series) value.toFixed()
      const result: number = await sum(series)
      // @ts-expect-error wrong iteration element
      sum((async function*(){ yield "s" })())
    `))
    for (const file of ["tasks.mjs","flow.mjs"]) run(app.root,text(join(here,"runtime",file)))
  })
  await t.test("a trusted host adapter owns its listener and errors, the KLIB transports only the contract",async ()=>{
    const app=fixture(join(root,"host"),"opt",{...deps,"kjs-events":"*"})
    await install(app.root,pkg,archive)
    app.put("node_modules/kjs-events/package.json",{name:"kjs-events",version:"1.0.0",type:"module",
      kjs:{format:1,plugins:["./plugin.mjs"]}})
    const plugin=text(join(here,"host/adapter.mjs"))
    app.put("node_modules/kjs-events/plugin.mjs",plugin)
    for(const file of ["Main.kt","events.mjs"]) app.put("src/"+file,text(join(here,"host",file)))
    app.put("src/Origin.kt","import `events.mjs`.default as Event\nfun publicEvent() = Event")
    await app.compile()
    const [lib]=projectionLibraries([join(app.root,"dist/opt.klib")])
    const data=JSON.stringify(lib.types)
    assert.match(data,/events:listen/)
    assert.doesNotMatch(data,/handlesRejection|events\.attach/)
    run(app.root,text(join(here,"host/run.mjs")))
    execFileSync(process.execPath,[join(here,"host/lifecycle.mjs")],{cwd:app.root,timeout:30000})
    app.put("src/Bad.kt",`
      import \`events.mjs\`.default as Event
      import dev.kjs.coroutines.JsTaskScope
      fun test() {
          val bad:suspend (Int)->Int = { it }
          with(JsTaskScope()) { Event(onSave = bad) }
      }`)
    await assert.rejects(app.compile(),/TS2345 Cannot pass/)
  })
  await t.test("two npm modules resolve one coroutine dispatcher and one DOM KLIB in the final link",async ()=>{
    const lib=fixture(join(root,"producer"),"dispatcher",deps,{output:{type:"klib",dir:"dist"}})
    await install(lib.root,pkg,archive)
    lib.put("src/Dispatcher.kt",`package bridge
      import kotlinx.coroutines.*
      fun dispatcher():CoroutineDispatcher = Dispatchers.Default
      fun child(parent: Job): Job = Job(parent)
    `)
    await lib.compile()
    const app=fixture(join(root,"consumer"),"opt",{...deps,dispatcher:"1.0.0","@evil-kt/stdlib":"2.5.0"},
      {platform:"browser",output:{type:"library",stdlib:"@evil-kt/stdlib",dir:"dist"}})
    await install(app.root,pkg,archive)
    await install(app.root,"@evil-kt/stdlib",stdlib)
    const producer=join(app.root,"node_modules/dispatcher")
    write(join(producer,"package.json"),{name:"dispatcher",version:"1.0.0",dependencies:deps,
      kjs:{format:1,libraries:["./dist"]}})
    cpSync(join(lib.root,"dist/dispatcher.klib"),join(producer,"dist/dispatcher.klib"))
    app.put("src/Check.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
      import bridge.*
      import kotlinx.coroutines.*
      @JsExport suspend fun same():Boolean {
          val parent = Job()
          val job = child(parent)
          parent.cancel()
          job.join()
          return dispatcher() === Dispatchers.Default && job.isCancelled
      }
    `)
    const tools=await provision(projectAt(app.root).tools)
    for (const name of ["kotlinx-coroutines-core-js","kotlin-dom-api-compat","atomicfu-js","dev.kjs.coroutines"])
      assert.equal(tools.classpath.filter(path=>path.includes("/"+name)).length,1)
    const disabled=await provision({...projectAt(app.root).tools,projection:false})
    assert.equal(disabled.classpath.filter(path=>path.endsWith("/dev.kjs.runtime.klib")).length,1)
    await app.compile()
    run(app.root,`import assert from "node:assert/strict"
      import {same} from "./dist/opt.mjs"
      assert.equal(await same(),true)`)
  })
  await t.test("Vite per-file builds trim optional libraries and share the Kotlin runtime",async t=>{
    const sizes={}
    for(const mode of ["basic","unused","active"]) {
      const use=mode==="active"
      const app=fixture(join(root,mode),"app",{"@evil-kt/stdlib":"2.5.0",...(mode==="basic"?{}:deps)},
        {platform:"browser",compilerOptions:{freeCompilerArgs:["-Xir-per-file"]},
          output:{type:"library",stdlib:"@evil-kt/stdlib"}})
      await install(app.root,"@evil-kt/stdlib",stdlib)
      if (mode!=="basic") await install(app.root,pkg,archive)
      app.put("src/Main.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
        @JsExport suspend fun title(): String {
            ${use?"kotlinx.coroutines.delay(1)":""}
            return "Kotlin"
        }
      `)
      const entry=app.put("src/entry.ts",'export {title} from "./Main.kt"')
      const bundle=await build({root:app.root,configFile:false,logLevel:"error",plugins:[kotlinJs()],
        build:{lib:{entry,formats:["es"]},write:false,minify:true}})
      const chunk=[bundle].flat().flatMap(b=>b.output).find(c=>c.isEntry)
      assert.equal(chunk.moduleIds.filter(id=>id.endsWith("/@evil-kt/stdlib/dist/stdlib.mjs")).length,1)
      app.put("built.mjs",chunk.code)
      run(app.root,`import assert from "node:assert/strict"
        import {title} from "./built.mjs"
        assert.equal(await title(),"Kotlin")`)
      sizes[mode]=[Buffer.byteLength(chunk.code),gzipSync(chunk.code).length]
    }
    t.diagnostic("minified/gzip bytes "+JSON.stringify(sizes))
    assert(sizes.unused[1]<=sizes.basic[1]+256)
    assert(sizes.active[1]>sizes.unused[1])
  })
})
