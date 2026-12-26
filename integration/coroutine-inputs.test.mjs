import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {cpSync} from "node:fs"
import {join} from "node:path"
import test from "node:test"
import {fixture,run,temp,tsCheck} from "./coroutine-fixture.mjs"

const cli=join(import.meta.dirname,"../bin/kjs.mjs")
const source=join(import.meta.dirname,"async")
function setup(t,files,extra={},deps={}) {
  const app=fixture(temp(t),"catalog",deps,extra)
  for(const file of files) cpSync(join(source,file),join(app.root,"src",file))
  function compile() {
    const trace=app.put("trace.tsv","")
    const output=execFileSync(process.execPath,[cli,"compile","--force"],{
      cwd:app.root,encoding:"utf8",env:{...process.env,KJS_INFERENCE_TRACE:trace},stdio:"pipe"
    })
    assert.doesNotMatch(app.read("trace.tsv"),/^resolve\t(?:error|typescript|dynamic)\t/m)
    return output
  }
  return {...app,local:compile}
}

test("transparent Vue imports run watch, nextTick and onMounted without per-call TS queries",t=>{
  const app=setup(t,["Vue.kt"],{platform:"browser"},{vue:"3.5.44"})
  execFileSync("npm",["install","--no-audit","--no-fund","--ignore-scripts"],{cwd:app.root})
  app.local()
  run(app.root,`
    import {createRenderer,nextTick} from "vue"
    import {attach,testTick,next} from "./dist/catalog.mjs"
    import assert from "node:assert/strict"
    const renderer=createRenderer({createElement:()=>({}),createComment:()=>({}),insert(){},
      remove(){},patchProp(){},parentNode(){return null},nextSibling(){return null}})
    const errors=[],steps=globalThis.steps=[]
    const app=renderer.createApp({setup(){attach();return()=>null}})
    app.config.errorHandler=e=>errors.push(e.message)
    app.mount({})
    await nextTick()
    await nextTick()
    assert.deepEqual(steps.sort(),["mounted","saved"])
    assert.equal(await testTick(),"VUE")
    assert.equal(await next(),"HelloVUE")
    assert.deepEqual(errors,["Vue handled"])
    app.unmount()
  `)
})

for (const version of ["2.5.0","2.4.21"]) test("native Promise, PromiseLike, nullable payload, aliases and explicit await on "+version,async t=>{
  const app=setup(t,["Await.kt","api.ts"],{compilerOptions:{version}})
  app.put("src/other.ts",`
    export interface Promise<T> {readonly payload:T}
    export function local():Promise<string> {return {payload:"local"}}
  `)
  app.put("src/Local.kt","import local.other.local\nfun localValue():String = local().payload")
  app.local()
  tsCheck(app.put("check.mts",`
    import * as m from "./dist/catalog.mjs"
    const title: string = (await m.direct()).title
    const name: string = (await m.done()).author.name
    // @ts-expect-error readonly
    ;(await m.done()).id=0
  `))
  run(app.root,`
    import assert from "node:assert/strict"
    import * as api from "./dist/catalog.mjs"
    globalThis.requests=[]
    assert.equal(await api.demo(),"KotlinAdaAda1Kotlin")
    assert.equal(await api.chain(),"KotlinKotlin")
    assert.equal(await api.deep(),"KotlinAdaKotlin")
    assert.equal(await api.recovery(),"KotlinKotlinKotlinKotlinrecovered")
    assert.equal(await api.references(),"KOTLINKOTLINkotlinerrKOTLINKOTLIN")
    assert.equal(globalThis.finished,true)
    assert.equal(await api.timing(),"onetwoKotlin")
    assert.deepEqual(requests.map(r=>r.id),[1,2])
    assert.equal((await api.direct()).title,"Kotlin")
  `)
  app.put("src/Bad.kt",`import local.api.*
    import local.other.local
    fun ordinary() = read(1.0).await()
    suspend fun bad() {
        read(1.0).title
        read(1.0).await().id = 3.0
        read(1.0).await().author.email
        like().catch { "wrong" }
        local().await()
        optional(false).await().title
        maybe(true).await()
        read(1.0).catch { null }.await().title
        read(2.0).catch { "not a book" }.await().title
    }
  `)
  await assert.rejects(app.compile(),err=>{
    // 2.4 calls this a "nullable receiver of type", 2.5 a "nullable
    // type". The diagnostic must still identify the same position and type.
    const issues=err.message.split("\n").filter(line=>line.includes("Bad.kt:") && line.includes("error:"))
    assert.deepEqual(issues.map(line=>Number(line.match(/Bad\.kt:(\d+):/)[1])),[3,5,6,7,8,9,10,11,12,13],err.message)
    // The stock scope can name the candidate extension and its rejected receiver.
    const titleError=receiver=>new RegExp(process.env.KJS_STOCK_COMPILER==="1"
      ? "candidate 'var Book\\.title: String'.*receiver type mismatch.*'"+receiver+"'"
      : "unresolved reference 'title'.*'"+receiver+"'","i")
    const expected=[
      /suspend function.*await/i, titleError("Promise<Book>"), /reassigned/,
      /unresolved reference 'email'/i, /unresolved reference 'catch'.*JsPromiseLike<Book>/i,
      /receiver type mismatch|unresolved reference 'await'/i,
      /nullable (?:receiver of )?type 'Book\?'/, /nullable (?:receiver of )?type 'Promise<Book>\?'/,
      /nullable (?:receiver of )?type 'Book\?'/, titleError("Any")
    ]
    expected.forEach((pattern,i)=>assert.match(issues[i],pattern))
    return true
  })
})

test("the TS checker resolves a structural thenable while strict offline mode reports the boundary",async t=>{
  const app=fixture(temp(t),"catalog",{},{typescript:{fallback:"typescript"}})
  app.put("src/api.ts",`
    export interface Thenable {then(resolve:(value:{readonly id:number})=>void):void}
    export function source():Thenable {return {then(resolve){resolve({id:3})}}}
    export function unpack<T>(input:T): Promise<Awaited<T>> {return Promise.resolve(input)}
  `)
  app.put("src/Test.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
    import local.api.*
    @JsExport suspend fun test(): Double = unpack(source()).await().id
  `)
  const trace=app.put("trace.tsv","")
  execFileSync(process.execPath,[cli,"compile"],{cwd:app.root,env:{...process.env,KJS_INFERENCE_TRACE:trace}})
  assert.match(app.read("trace.tsv"),/resolve\ttypescript\t.*unpack.*structural thenable/)
  run(app.root,`import assert from "node:assert/strict"
    import {test} from "./dist/catalog.mjs"
    assert.equal(await test(),3)`)
  app.put("kotlin.json",{...app.settings,typescript:{fallback:"error"}})
  await assert.rejects(app.compile(),/needs TypeScript.*structural thenable/)
})

for(const version of ["2.5.0","2.4.21"]) test("synchronous and suspend callbacks keep their JS calling convention on "+version,async t=>{
  const app=setup(t,["Handlers.kt","emitter.ts"],{compilerOptions:{version}})
  const output=app.local()
  assert.match(output,/warning: JS callback returns a Promise/)
  for(const body of ["on(::load)","on(existing)","on { s -> load(s) }","on { s -> echo(s) }","ignore { load(it) }"])
    assert.ok(output.includes(body),output)
  assert.doesNotMatch(output,/on\(::sync\)|on\(ordinary\)|unknownHandler\(callback\)|anything \{|strictVoid\(::save\)/)
  run(app.root,`
    import assert from "node:assert/strict"
    import * as kt from "./dist/catalog.mjs"
    const values=[],steps=globalThis.steps=[],caught=globalThis.caught=[]
    globalThis.record=handler=>{
      const name=String(values.length)
      try {
        const result=handler(name)
        if (result instanceof Promise) result.catch(()=>{})
        values.push(result)
      } catch(error) {values.push(error)}
    }
    kt.register()
    assert.deepEqual(steps,["begin:0","begin:1","begin:2","begin:3","sync:4","sync:5","sync:6"])
    assert(values.slice(0,4).every(r=>r instanceof Promise))
    assert.equal(await values[1],undefined)
    assert.equal(await values[0],"0")
    assert.deepEqual(values.slice(4,7),["4","5","6"])
    assert(values[7] instanceof Error && values[7].message==="failed")
    assert(values[8] instanceof Promise)
    assert.equal(values[9],1)
    await Promise.all(values)
    assert.deepEqual(steps.slice(7),["end:0","end:1","end:2","end:3"])
    assert.equal(await kt.use(),"TITLETITLETITLEB")
    assert.equal(await kt.go(),"OKCHOICECHOICENESTEDRESULT")
    assert.equal(await kt.mixed(),"promise")
    kt.more()
    assert.equal(values[10],"10")
    assert(values[11] instanceof Promise)
    await assert.rejects(values[11],/11/)
    assert(globalThis.inlineResult instanceof Promise)
    assert.equal(await inlineResult,"INLINE")
    assert.deepEqual(caught,["observed"])
  `)
  if (version!=="2.5.0") return
  const bad=`import local.emitter.*
    fun local(call:(String)->Unit) { call("sync") }
    fun bad(){
        checked { load(it); true }
        checked(::load)
        numeric { save(it); 1 }
        literal { save(it) }
        strictVoid(::load)
        asyncOnly { it.uppercase() }
        asyncOnly { save(it) }
        on { it.nonexistent }
        local { load(it) }
        val saved:suspend (Int)->String={"wrong"}
        on(saved)
        results { load(it.data.email) }
        effects(::load) { it.missing }
    }`
  app.put("src/Bad.kt",bad)
  await assert.rejects(app.compile(),err=>{
    const issues=err.message.split("\n").filter(line=>line.includes("Bad.kt:") && line.includes("error:"))
    assert.deepEqual(issues.map(line=>Number(line.match(/Bad.kt:(\d+):/)[1])),[4,5,6,7,8,9,10,11,12,14,15,16],err.message)
    for (const pattern of [/Promise<boolean>.*boolean/,/Promise<string>.*boolean/,/Promise<.*>.*number/,
        /Promise<void>.*undefined/,/Promise<string>.*Promise<void>/,/string.*Promise<string>/,/Promise<void>.*Promise<string>/])
      assert.match(issues.shift(),pattern)
    assert.match(err.message,/suspend function.*load/i)
    assert.doesNotMatch(err.message,/cannot infer type for type parameter/i)
    return true
  })
})
