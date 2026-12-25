import test from "node:test"
import assert from "node:assert/strict"
import {join} from "node:path"
import {build} from "vite"
import {kotlinJs} from "../tool/vite.mjs"
import {developmentSession} from "../tool/index.mjs"
import {directCompletion,examples,fixture,install,run,stdlib,temp,text} from "./coroutine-fixture.mjs"

const main=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import local.catalog.fetchBook
@JsExport suspend fun title(): String = fetchBook(1.0).await().title
`
const other=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
@JsExport suspend fun heading(): String = title() + "!"
`
const events=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
@JsExport suspend fun publish(action:suspend (String)->Unit) {
    action("start")
}
@JsExport suspend fun flush(): Unit {
    publish { check(it=="start") }
}
@JsExport fun callback(): suspend () -> Unit = { flush() }
@JsExport suspend fun status(): Unit = Unit
`
function entry(perFile) {
  return `
    import {heading} from "virtual:kotlin"
    import {title} from "${perFile?"./Main.kt":"virtual:kotlin"}"
    export {publish,flush,callback,status} from "${perFile?"./Events.kt":"virtual:kotlin"}"
    const request: Promise<string> = title()
    export const result = Promise.all([request,heading()])
  `
}

for(const mode of ["shared module","shared per-file","inline per-file"]) test("Vite "+mode+" links Kotlin suspend exports and TS imports",async t=>{
  const files=mode.endsWith("per-file"), shared=mode.startsWith("shared")
  const app=fixture(temp(t),"shelf",shared?{"@evil-kt/stdlib":"2.5.0"}:{},{platform:"browser",
    compilerOptions:{freeCompilerArgs:files?["-Xir-per-file"]:[]},
    output:{type:"library",...(shared?{stdlib:"@evil-kt/stdlib"}:{})}})
  if (shared) await install(app.root,"@evil-kt/stdlib",stdlib)
  app.put("src/catalog.ts",text(join(examples,"async-books/src/catalog.ts")))
  app.put("src/Main.kt",main)
  app.put("src/Header.kt",other)
  app.put("src/Events.kt",events)
  const input=app.put("src/entry.ts",entry(files))
  const bundle=await build({root:app.root,configFile:false,logLevel:"error",plugins:[kotlinJs()],
    build:{lib:{entry:input,formats:["es"]},write:false,minify:true}})
  const chunk=[bundle].flat().flatMap(b=>b.output).find(c=>c.isEntry)
  assert.equal(chunk.moduleIds.filter(id=>id.endsWith("/@evil-kt/stdlib/dist/stdlib.mjs")).length,shared?1:0)
  app.put("built.mjs",chunk.code)
  const verify=`
    ${directCompletion}
    const seen=[]
    assert.equal(await publish(async (...args)=>{seen.push(args)}),undefined)
    assert.deepEqual(seen,[["start"]])
    await directUnit(flush)
    await directUnit(callback())
    await directUnit(status)
  `
  run(app.root,`import assert from "node:assert/strict"
    import {result,flush,publish,callback,status} from "./built.mjs"
    ${verify}
    assert.deepEqual(await result,["Kotlin","Kotlin!"])`)
  if (!files) return

  const session=developmentSession(app.root)
  try {
    await session.build()
    const checkEvents=()=>run(app.root,`import assert from "node:assert/strict"
      import {flush,publish,callback,status} from "./.kjs/dev/kotlin_shelf/Events.export.mjs"
      ${verify}`)
    checkEvents()
    app.put("src/Events.kt",events.replace('check(it=="start")','check(it.length==5)'))
    const hot=await session.build()
    assert.equal(hot.stats.backend,"resident")
    assert.deepEqual(hot.stats.files,["Events.kt"])
    checkEvents()
    // The same exported name can change its completion convention in a
    // resident session. Re-read the module and its types after both edits.
    const eventTypes=".kjs/dev/kotlin_shelf/Events.export.d.mts"
    app.put("src/Events.kt",events.replace("status(): Unit = Unit",'status(): String = "ready"'))
    const scalar=await session.build()
    assert.equal(scalar.stats.backend,"resident")
    assert.deepEqual(scalar.stats.files,["Events.kt"])
    assert.match(app.read(eventTypes),/status\(\): Promise<string>/)
    run(app.root,`import assert from "node:assert/strict"
      import {status} from "./.kjs/dev/kotlin_shelf/Events.export.mjs"
      assert.equal(await status(),"ready")`)
    app.put("src/Events.kt",events)
    assert.equal((await session.build()).stats.backend,"resident")
    assert.match(app.read(eventTypes),/status\(\): Promise<void>/)
    checkEvents()
    const js=".kjs/dev/kotlin_shelf/Main.mjs",before=app.read(js)
    const header=".kjs/dev/kotlin_shelf/Header.mjs",caller=app.read(header)
    const types=".kjs/dev/kotlin_shelf/Main.export.d.mts",declaration=app.read(types)
    assert.match(declaration,/title\(\): Promise<string>/)
    app.put("src/Main.kt",main.replace("await().title","await().email"))
    await assert.rejects(session.build(),error=>{
      assert.match(error.message,/unresolved reference 'email'/i)
      assert.equal(error.location?.line,3)
      return true
    })
    assert.equal(app.read(js),before)
    const next=main.replace("1.0","2.0")
    app.put("src/Main.kt",next)
    const start=performance.now()
    const changed=await session.build()
    t.diagnostic("suspend body "+Math.round(performance.now()-start)+"ms "+JSON.stringify(changed.stats))
    assert.equal(changed.stats.fir,"resident")
    assert.equal(changed.stats.backend,"resident")
    assert.deepEqual(changed.stats.files,["Main.kt"])
    assert.deepEqual(changed.changedModules,[join(app.root,js)])
    assert.notEqual(app.read(js),before)
    assert.equal(app.read(header),caller)
    assert.equal(app.read(types),declaration)
    const good=app.read(js)
    const sync=next.replace("suspend fun","fun").replace("fetchBook(2.0).await().title",'"a sync title"')
    app.put("src/Main.kt",sync)
    await assert.rejects(session.build(),/TS2322/)
    assert.equal(app.read(js),good)
    assert.equal(app.read(types),declaration)
    app.put("src/entry.ts",entry(true).replace("request: Promise<string>","request: string"))
    const repair=await session.build()
    assert.match(app.read(types),/title\(\): string/)
    assert.notEqual(app.read(js),good)
    assert.notEqual(app.read(header),caller)
    app.put("src/entry.ts",entry(true))
    app.put("src/Main.kt",main)
    const undo=await session.build()
    assert.equal(app.read(types),declaration)
    assert.equal(app.read(header),caller)
    t.diagnostic("signature change, TS-only repair and undo "+JSON.stringify([repair.stats?.files,undo.stats?.files]))
  } finally {await session.close()}
})
