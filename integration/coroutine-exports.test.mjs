import test from "node:test"
import assert from "node:assert/strict"
import {execFileSync} from "node:child_process"
import {cpSync,readFileSync,readdirSync,unlinkSync} from "node:fs"
import {unzipSync} from "fflate"
import {join} from "node:path"
import {projectionLibraries} from "../tool/klib.mjs"
import {directCompletion,examples,fixture,install,run,stdlib,temp,tsCheck,write} from "./coroutine-fixture.mjs"

test("Book JS, TS and Kotlin agree on nullable async results, typed arrays and clock order",async t=>{
  const app=fixture(temp(t),"books")
  app.put("tsconfig.json",{compilerOptions:{module:"NodeNext",strict:true,target:"ES2022"}})
  cpSync(join(examples,"async-books/src"),join(app.root,"src"),{recursive:true})
  await app.compile()
  for (const bytes of Object.values(unzipSync(readFileSync(join(app.root,"dist/books.klib")))))
    assert(!Buffer.from(bytes).includes(app.root))
  run(app.root,`
    import assert from "node:assert/strict"
    import {findBook,listen,saveAll,titles} from "./dist/books.mjs"
    const request=findBook(1)
    assert(request instanceof Promise)
    assert.equal((await request).title,"Kotlin")
    assert.equal(await titles(),"Kotlin & JavaScript")
    assert.deepEqual(await listen(),["Kotlin","Kotlin by Ada","JavaScript"])
    assert.deepEqual(await listen(),["Kotlin","Kotlin by Ada","JavaScript"])
    assert.deepEqual(await Promise.all(saveAll()),["Kotlin by Ada","JavaScript by Ada"])
  `)
  tsCheck(app.put("client.mts",`
    import {findBook,saveAll,visitBook} from "./dist/books.mjs"
    const tasks: Array<Promise<string>> = saveAll()
    const task: Promise<void> = visitBook(1,async book=>{
      const title: string = book.title
      // @ts-expect-error nested callback type retains read-only fields
      book.id=0
      // @ts-expect-error no such field
      book.email
    })
    const request = findBook(1)
    const title: string | undefined = (await request)?.title
    // @ts-expect-error a Promise is not the book
    request.title
    // @ts-expect-error nullable
    ;(await request).title
    const book = (await request)!
    const author: string = book.author.name
    // @ts-expect-error missing field
    book.email
    // @ts-expect-error readonly
    book.id = 1
    // @ts-expect-error nested readonly
    book.author.name = ""
  `))
})

const header=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package catalog

import kotlin.coroutines.*
import kotlin.js.Promise
`

const functions=`
@JsExport class Book(val id:Int, val title:String)

private suspend fun tick(): Unit = suspendCoroutine { c ->
    val resume = { c.resume(Unit) }
    js("queueMicrotask")(resume)
}

@JsExport suspend fun findBook(id:Int, suffix:String="!"): Book? {
    tick()
    return if (id==0) null else Book(id,"Kotlin"+suffix)
}
@JsExport suspend fun immediate(): String = "now"
@JsExport suspend fun save(book:Book) { tick(); check(book.id > 0) }
@JsExport suspend fun saved(): Unit = Unit
@JsExport suspend fun defaulted(value:Int=7) { check(value==7) }
@JsExport suspend fun failUnit(late:Boolean): Unit {
    if (late) tick()
    error("save failed")
}
@JsExport suspend fun boxed(): Any = Unit
@JsExport suspend fun optionalUnit(present:Boolean): Unit? {
    tick()
    return if (present) Unit else null
}
@JsExport fun unit(): Any = Unit
@JsExport fun explicitUnit(): Promise<Unit> = Promise.resolve(Unit)
@JsExport suspend fun notify(fn:suspend ()->Unit) {
    check(fn()===Unit)
}
@JsExport suspend fun started(fn:suspend String.()->String):String =
    suspendCoroutine { c -> fn.startCoroutine("start",c) }
@JsExport fun deferred(fn:suspend ()->String, receive:(String)->Unit):()->Unit {
    val c=fn.createCoroutine(Continuation(EmptyCoroutineContext) { receive(it.getOrThrow()) })
    return { c.resume(Unit) }
}
private suspend fun <T> invokeLater(fn:suspend (T)->T, value:T):T {
    tick()
    return fn(value)
}
private suspend fun <T> call(fn:suspend ()->T):T = fn()
@JsExport suspend fun boxedCallback(fn:suspend ()->Unit):Any = call(fn)
@JsExport suspend fun viaGetter(get:()->suspend (String)->String) = invokeLater(get(),"getter")
@JsExport suspend fun checkKotlin(): Boolean {
    val callback: suspend () -> Unit = { tick() }
    check(saved()===Unit && callback()===Unit && notify(callback)===Unit)
    return save(Book(1,"title"))===Unit
}
@JsExport fun writer(): suspend (Book)->Unit = ::save
@JsExport fun writerLambda(): suspend ()->Unit = { tick() }
@JsExport fun forward(fn:suspend(String,Int)->String): suspend (Int)->String = { id ->
    tick()
    fn("item",id)
}
@JsExport suspend fun fail(late:Boolean):String {
    if (late) tick()
    throw IllegalStateException(if (late) "after" else "before")
}
@JsExport suspend fun <T> echo(value:T):T { tick(); return value }
@JsExport fun explicit():Promise<String> = Promise.resolve("ok")
@JsExport suspend fun nested():Promise<String> = explicit()
@JsExport suspend fun runTask(action:suspend (Book)->String) = action(findBook(1)!!)
`

const library=header+`import dev.kjs.JsSignature
import dev.kjs.jsinfer
${functions}
@JsExport
@JsSignature("<T>(rank: T): Readonly<{ code: string; meta: { rank: T }; note?: string }>")
suspend fun badge(rank:dynamic):jsinfer {
    tick()
    val value = js("({code:'KJS', meta:{}})")
    value.meta.rank = rank
    return value
}
@JsExport suspend fun preset() = badge(7)
@JsExport suspend fun pages() = mutableMapOf("one" to 1.0)
@JsExport suspend fun tags() = setOf("kt")
@JsExport suspend fun frozen() = mapOf("a" to setOf("b"))
@JsExport suspend fun optional(enabled:Boolean) = if (enabled) mapOf("a" to setOf("b")) else null
@JsExport suspend fun unproven(input:Map<String,Int>, enabled:Boolean) =
    if (enabled) mapOf("a" to 1) else input
@JsExport fun directMap() = Promise.resolve(mapOf("a" to setOf("b")))
@JsExport suspend fun nestedMap() = Promise.resolve(mutableMapOf("n" to 1))
@JsExport suspend fun batch() = arrayOf(mutableMapOf("id" to 1))
@JsExport @JsName("Shelf") class ReadingList {
    @JsName("update") suspend fun commit(fn:suspend (String,Int)->Unit) {
        tick()
        fn("title",42)
    }
    suspend fun detail(id:Int) = findBook(id)?.title ?: "missing"
    @JsName("preview") suspend fun row() = badge("code")
    suspend fun frozen() = mapOf("a" to setOf("b"))
}
@JsExport fun makeTask(prefix:String): suspend (Int)->String = { id -> tick(); prefix+id }
`

function npm(root,...args) {
  return execFileSync("npm",[...args,"--ignore-scripts","--offline","--no-audit","--no-fund"],{cwd:root,encoding:"utf8"})
}

const boundaryChecks=`
  ${directCompletion}
  const book=await api.findBook(1)
  await directUnit(api.saved)
  await directUnit(api.defaulted)
  await directUnit(()=>api.save(book),true)
  await directUnit(()=>api.writer()(book),true)
  await directUnit(api.writerLambda(),true)
  await directUnit(()=>api.failUnit(false),false,true)
  await directUnit(()=>api.failUnit(true),true,true)
  assert.equal(await api.checkKotlin(),true)
  assert.notEqual(api.unit(),undefined)
  assert.equal(await api.boxed(),api.unit())
  assert.equal(await api.optionalUnit(true),api.unit())
  assert.equal(await api.optionalUnit(false),null)
  assert.equal(await api.explicitUnit(),api.unit())
  assert.equal(await api.echo(api.unit()),api.unit())
  // Overlap continuations with different JS conventions. A Kotlin lambda
  // called through a generic Kotlin function must still return the singleton.
  const writer=api.writerLambda()
  const tag=Symbol.for("dev.kjs.suspend.v1")
  for (const fn of [writer,api.writer()]) {
    assert.equal(fn[tag],true)
    assert.equal(Object.prototype.propertyIsEnumerable.call(fn,tag),false)
  }
  const mixed=await Promise.all([writer(),api.echo(api.unit()),api.save(book),api.boxedCallback(writer)])
  assert.equal(mixed[0],undefined)
  assert.equal(mixed[1],api.unit())
  assert.equal(mixed[2],undefined)
  assert.equal(mixed[3],api.unit())
  const calls=[]
  assert.equal(await api.notify(async (...args)=>{ calls.push(args); return 2 }),undefined)
  assert.equal(await api.runTask(async (...args)=>{ calls.push(args); return args[0].title }),"Kotlin!")
  const shelf=new api.Shelf()
  assert.equal(await shelf.update((...args)=>{ calls.push(args); return Promise.resolve() }),undefined)
  const forward=api.forward(async (...args)=>{ calls.push(args); return args.join("-") })
  assert.equal(await forward(7),"item-7")
  assert.deepEqual(calls.map(a=>a.length),[0,1,2,2])
  assert(calls[1][0] instanceof api.Book)
  assert.deepEqual(calls[2],["title",42])
  assert.deepEqual(calls[3],["item",7])
  let reads=0
  const key=await api.viaGetter(()=>{
    reads++
    return async (...args)=>{assert.deepEqual(args,["getter"]);return args[0]}
  })
  assert.equal(reads,1)
  assert.equal(key,"getter")
  assert.equal(await api.started(async (...args)=>{assert.deepEqual(args,["start"]);return args[0]}),"start")
  const pending=Promise.withResolvers()
  let received
  const resume=api.deferred(async (...args)=>{received=args;return "lazy"},pending.resolve)
  assert.equal(received,undefined)
  resume()
  assert.equal(await pending.promise,"lazy")
  assert.deepEqual(received,[])
  const reason=new Error("failure")
  await assert.rejects(api.notify(()=>{throw reason}),e=>e===reason)
  await assert.rejects(api.notify(()=>Promise.reject(reason)),e=>e===reason)
  await assert.rejects(api.started(async()=>{throw reason}),e=>e===reason)
  for (const missing of [undefined,null]) {
    const check=e=>e instanceof Error && Object.hasOwn(e,"reason") && e.reason===missing
    await assert.rejects(api.notify(()=>Promise.reject(missing)),check)
    await assert.rejects(api.runTask(()=>{throw missing}),check)
  }
  await assert.rejects(api.save(new api.Book(-1,"bad")),/Check failed/)
  // The declared JS arity and Kotlin-looking string properties are not ABI evidence.
  function fixed(value,spare) {
    assert.equal(arguments.length,1)
    assert.equal(spare,undefined)
    return {then(resolve){resolve(value.title);resolve("twice")}}
  }
  fixed.$arity=1
  assert.equal(await api.runTask(Object.freeze(fixed)),"Kotlin!")
`

test("standalone Kotlin 2.4.21 links suspend callbacks without the optional FIR plugin or declarations",async t=>{
  const app=fixture(temp(t),"legacy",{},{
    compilerPlugins:[],compilerOptions:{version:"2.4.21",generateDts:false}
  })
  app.put("src/Exports.kt",header+functions+`
    @JsExport class Shelf {
        suspend fun update(fn:suspend (String,Int)->Unit) { tick(); fn("title",42) }
    }
  `)
  await app.compile()
  run(app.root,`import assert from "node:assert/strict"
    import * as api from "./dist/legacy.mjs"
    ${boundaryChecks}`)
})

test("ES5 completes exported Unit directly and retains the internal result",async t=>{
  const app=fixture(temp(t),"legacy",{},{compilerPlugins:[],compilerOptions:{target:"es5"}})
  app.put("src/Plain.kt",header+`
    @JsExport suspend fun save() = suspendCoroutine<Unit> { c ->
        val resume = { c.resume(Unit) }
        js("queueMicrotask")(resume)
    }
    @JsExport suspend fun inside():Boolean = save()===Unit
  `)
  await app.compile()
  run(app.root,`import assert from "node:assert/strict"
    import {save,inside} from "./dist/legacy.mjs"
    ${directCompletion}
    await directUnit(save,true)
    assert.equal(await inside(),true)`)
})

test("only direct Unit exports need a newer shared promise helper",async t=>{
  const app=fixture(temp(t),"compat",{"@evil-kt/stdlib":"0.0.1-2.5.0"},{
    compilerPlugins:[],output:{type:"library",dir:"dist"}
  })
  const path=join(await install(app.root,"@evil-kt/stdlib",stdlib),"package.json")
  const pkg=JSON.parse(readFileSync(path,"utf8"))
  assert.equal(pkg.kjsStdlib.unitCompletion,1)
  delete pkg.kjsStdlib.unitCompletion
  write(path,pkg)
  app.put("src/Compat.kt",header+'@JsExport suspend fun name():String = "ok"')
  await app.compile()
  const previous=app.read("dist/compat.mjs")
  app.put("src/Compat.kt",header+'@JsExport suspend fun save():Unit = Unit')
  await assert.rejects(app.compile(),/kjsStdlib.unitCompletion=1/)
  assert.equal(app.read("dist/compat.mjs"),previous)
})

for (const layout of ["shared","shared per-file","managed per-file"]) test(layout+" preserves the complete async public surface",async t=>{
  const shared=layout.startsWith("shared")
  const app=fixture(temp(t),"catalog",shared?{"@evil-kt/stdlib":"0.0.1-2.5.0"}:{},{
    compilerOptions:{freeCompilerArgs:layout.endsWith("per-file")?[]:["-Xir-per-module"]},
    output:{type:"library",dir:"dist",includeKlib:true}
  })
  if(shared) await install(app.root,"@evil-kt/stdlib",stdlib)
  const model = "@JsExport class Book(val id:Int, val title:String)"
  app.put("src/Book.kt","@file:OptIn(kotlin.js.ExperimentalJsExport::class)\npackage catalog\n"+model)
  app.put("src/Catalog.kt",library.replace(model,""))
  await app.compile()
  tsCheck(app.put("consumer.mts",`
    import {Shelf,echo,badge,pages,preset,makeTask,runTask} from "./dist/catalog.mjs"
    const value: Promise<string> = echo(Promise.resolve("x"))
    const shelf = new Shelf()
    const nested: string = (await shelf.preview()).meta.rank
    const id: number = (await badge({id:12})).meta.rank.id
    const n: number = (await preset()).meta.rank
    const map: Map<string,number> = await pages()
    const readonly: ReadonlyMap<string,ReadonlySet<string>> = await shelf.frozen()
    // @ts-expect-error nested view remains readonly
    ;(await shelf.frozen()).get("a")!.clear()
    const title: Promise<string> = runTask(async b=>b.title)
    // @ts-expect-error the completion value is a string
    const count: Promise<number> = makeTask("a")(1)
    // @ts-expect-error generic type is retained
    ;(await badge({id:12})).meta.rank.email
  `))
  run(app.root,`
    import assert from "node:assert/strict"
    import * as api from "./dist/catalog.mjs"
    ${boundaryChecks}
    import {Shelf,echo,badge,pages,preset,makeTask,runTask} from "./dist/catalog.mjs"
    assert.equal(await echo(Promise.resolve("ok")),"ok")
    assert.equal((await new Shelf().preview()).meta.rank,"code")
    assert.equal((await badge(3)).meta.rank,3)
    assert.equal((await preset()).meta.rank,7)
    assert.equal((await pages()).get("one"),1)
    assert.equal(await makeTask("ok")(1),"ok1")
    assert.equal(await runTask(async b=>b.title),"Kotlin!")
  `)
})

test("independent npm consumers use only KLIB or only ESM and .d.mts for the same suspend exports",async t=>{
  const root=temp(t)
  const producer=fixture(join(root,"producer"),"catalog",{},{
    compilerOptions:{freeCompilerArgs:["-Xir-per-module"]}})
  producer.put("src/Catalog.kt",library)
  await producer.compile()
  const [lib]=projectionLibraries([join(producer.root,"dist/catalog.klib")])
  const symbol=name=>lib.symbols.find(s=>s.name==="catalog."+name)
  assert.equal(symbol("badge").suspend,true)
  assert.equal(symbol("badge").plan[0],"plan")
  assert.equal(symbol("preset").jsExport.output[0],"shape")
  assert.equal(symbol("ReadingList.row").jsExport.owner,"Shelf")
  assert(!symbol("explicit")?.suspend)
  assert.doesNotMatch(producer.read("dist/catalog.d.mts"),/Continuation|jsinfer|Shape_/)
  // Pack once. Each independent consumer is given just its half of the payload.
  producer.put("package.json",{name:"catalog",version:"1.0.0",files:["dist"],type:"module",
    exports:{".":{types:"./dist/catalog.d.mts",import:"./dist/catalog.mjs"}},
    kjs:{format:1,kotlin:"2.5.0",requires:["kotlin"],libraries:["./dist/catalog.klib"]}})
  const tgz=join(root,JSON.parse(npm(producer.root,"pack","--json","--pack-destination",root))[0].filename)
  const clients={}
  for (const name of ["kotlin","typescript"]) {
    const consumer=fixture(join(root,name+"-app"),"reader",{catalog:"file:"+tgz})
    npm(consumer.root,"install")
    const dest=join(consumer.root,"node_modules/catalog/dist")
    // Remove files only in this disposable npm installation.
    for (const f of readdirSync(dest)) if (f.endsWith(".klib")!==(name==="kotlin")) unlinkSync(join(dest,f))
    clients[name]=consumer
  }
  const js=clients.typescript
  await install(js.root,"@evil-kt/stdlib",stdlib)
  assert.deepEqual(readdirSync(join(js.root,"node_modules/catalog/dist")).sort(),["catalog.d.mts","catalog.mjs"])
  tsCheck(js.put("client.mts",`
    import * as api from "catalog"
    const b = (await api.findBook(1))!
    const nullable: api.Book | null | undefined = await api.findBook(0)
    const unit: void = await api.save(b)
    const published: Promise<void> = new api.Shelf().update(async (title,id)=>{title.toLowerCase();id.toFixed()})
    // @ts-expect-error no continuation parameter is supplied
    api.runTask(async (book,continuation)=>book.title)
    const text: string = await api.explicit()
    const plain: Promise<string> = api.nested()
    const flattened: Promise<number> = api.echo(Promise.resolve(7))
    const badge = await api.badge({value:8})
    const rank: number = badge.meta.rank.value
    // @ts-expect-error not a field from the generic argument
    badge.meta.rank.email
    // @ts-expect-error readonly from the signature
    badge.code = "changed"
    const preset: number = (await api.preset()).meta.rank
    const p: string = (await new api.Shelf().preview()).meta.rank
    const pages: Map<string,number> = await api.pages()
    const live: Map<string,number> = await api.nestedMap()
    const direct: ReadonlyMap<string,ReadonlySet<string>> = await api.directMap()
    const group: Array<Map<string,number>> = await api.batch()
    const optional = await api.optional(true)
    optional?.get("a")?.has("b")
    // @ts-expect-error nullable container
    optional.get("a")
    const unproven = await api.unproven(await api.pages(),false)
    // @ts-expect-error an unmarked alternative need not have native Map storage
    unproven.get("a")
    const set: ReadonlySet<string> = await api.tags()
    // @ts-expect-error readonly in the payload
    ;(await api.tags()).add("x")
    const labels = (await new api.Shelf().frozen()).get("a")!
    labels.has("b")
    // @ts-expect-error nested storage stays readonly
    labels.add("x")
    const result: Promise<string> = api.runTask(async value => value.title)
    // @ts-expect-error callback must return a promise
    api.runTask(value => value.title)
    // @ts-expect-error callback payload
    api.runTask(async value => value.id)
    const task: (id:number)=>Promise<string> = api.makeTask("ok")
  `))
  const runtime=run(js.root,`
    import * as api from "catalog"
    import assert from "node:assert/strict"
    assert(api.immediate() instanceof Promise)
    const task=api.findBook(1)
    assert(task instanceof Promise)
    const book=await task
    assert(book instanceof api.Book)
    assert.equal(book.title,"Kotlin!")
    assert.equal(await api.findBook(0),null)
    assert.deepEqual(await Promise.all([api.findBook(2,"a"),api.findBook(3,"b")]).then(bs=>bs.map(b=>b.title)),["Kotlina","Kotlinb"])
    assert.equal(await api.echo(Promise.resolve(7)),7)
    assert.equal(await api.nested(),"ok")
    assert.equal(await api.explicit(),"ok")
    assert.equal((await api.preset()).meta.rank,7)
    assert.equal((await new api.Shelf().preview()).meta.rank,"code")
    assert((await api.frozen()).get("a").has("b"))
    assert((await api.pages()) instanceof Map)
    assert.equal(await api.optional(false),null)
    assert((await api.optional(true)).get("a").has("b"))
    assert((await api.directMap()).get("a").has("b"))
    assert.equal((await api.nestedMap()).get("n"),1)
    assert.equal((await api.batch())[0].get("id"),1)
    assert((await api.tags()) instanceof Set)
    { ${boundaryChecks} }
    for(const late of [false,true]) {
      const p=api.fail(late)
      assert(p instanceof Promise)
      await assert.rejects(p,e=>e instanceof Error && e.message===(late?"after":"before"))
    }
    const reason=new Error("JS rejected")
    await assert.rejects(api.runTask(async()=>{throw reason}),e=>e===reason)
    assert.equal(await api.makeTask("item")(3),"item3")
    console.log("JS callback argument counts 0/1/2, Unit resolves to undefined")
  `)
  t.diagnostic(runtime.trim())
  const kt=clients.kotlin
  assert.deepEqual(readdirSync(join(kt.root,"node_modules/catalog/dist")),["catalog.klib"])
  kt.put("src/Reader.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
    import catalog.*
    @JsExport suspend fun inspect(): String {
        check(checkKotlin())
        check(save(Book(1,"reader")) === Unit)
        val rank: Int = badge(42).meta.rank
        val n: Int = preset().meta.rank
        val title: String = findBook(1)!!.title
        return title + (rank+n)
    }
    @JsExport suspend fun viaLibrary(fn:suspend (Book)->String):String = runTask(fn)
    @JsExport suspend fun saveInLibrary() = save(Book(1,"ok"))
  `)
  await kt.compile()
  run(kt.root,`import assert from "node:assert/strict"
    import {inspect,viaLibrary,saveInLibrary} from "./dist/reader.mjs"
    ${directCompletion}
    assert.equal(await inspect(),"Kotlin!49")
    await directUnit(saveInLibrary,true)
    assert.equal(await viaLibrary(async (...args)=>{
      assert.equal(args.length,1)
      return args[0].title
    }),"Kotlin!")`)
  const compiled=kt.read("dist/reader.mjs")
  write(join(kt.root,"src/Bad.kt"),`import catalog.*
    fun wrong() = badge(0)
    suspend fun invalid() = badge("rank").meta.email
  `)
  await assert.rejects(kt.compile(),err=>/suspend function.*badge/i.test(err.message) && /unresolved reference 'email'/i.test(err.message))
  assert.equal(kt.read("dist/reader.mjs"),compiled)
})
