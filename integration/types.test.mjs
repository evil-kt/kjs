import { linkedOutput } from "./linked-output.mjs"
import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { resolve, join } from "node:path"
import { unzipSync } from "fflate"
import { compileProject } from "../tool/compile.mjs"
import { projectAt } from "../tool/project.mjs"

const repo = resolve(import.meta.dirname, "..")
const read = p => readFileSync(p, "utf8")
const hasProjection = file => Object.keys(unzipSync(readFileSync(file))).some(
  key => key.includes("linkdata/package_dev.kjs.projections/") && key.endsWith(".knm"))
const write = (path, value) => writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value))
function fixture(t, example = false) {
  const cache = join(repo, ".kjs")
  mkdirSync(cache, { recursive: true })
  const root = mkdtempSync(join(cache, "types-"))
  const previous = { ...process.env }
  t.after(() => {
    rmSync(root, { force: true, recursive: true })
    for (const key of ["KJS_INFERENCE_TRACE", "KJS_INFERENCE_MODE"]) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  })
  const path = p => join(root, p)
  const trace = path("trace.tsv")
  process.env.KJS_INFERENCE_TRACE = trace
  delete process.env.KJS_INFERENCE_MODE
  const put = (file, value) => write(path(file), value)
  mkdirSync(path("src"))
  if (example) {
    for (const f of ["src", "package.json", "kotlin.json", "run.mjs"]) cpSync(join(repo, "examples/type-system", f), path(f), { recursive: true })
  } else put("package.json", { name: "type-fixture", private: true, type: "module" })
  function config(fallback = "typescript", extra = {}) {
    put("kotlin.json", { name: "app", platform: "browser", typescript: { api: "src/api.ts", fallback },
      output: { type: "library", dir: "dist" }, ...extra })
  }
  const compile = () => {
    write(trace, "")
    return compileProject(root, { force: true })
  }
  const routes = () => read(trace).trim().split("\n").filter(Boolean).map(line => {
    const [stage, route, name, key, result, us, reason] = line.split("\t")
    return { stage, route, name, key, result, us: Number(us), reason }
  })
  return { root, path, put, config, compile, routes }
}

test("the same signature from JS, npm and Kotlin uses aliases, Kotlin Int and identical diagnostics", async t => {
  const { path, put, config, compile, routes } = fixture(t)
  const module = "node_modules/test-lib"
  mkdirSync(path(module), { recursive: true })
  put("package.json", { name: "test-js", private: true, type: "module", dependencies: { "test-lib": "1.0.0" } })
  put(module + "/package.json", { name: "test-lib", version: "1.0.0", type: "module",
    exports: { ".": { types: "./index.d.ts", default: "./index.js" } } })
  const signature = "<T extends number>(x: T): T"
  put(module + "/index.d.ts", "export declare function generic" + signature)
  put(module + "/index.js", "export function generic(x) {return x}")
  const js = "/** @template {number} T\n * @param {T} x\n * @returns {T}\n */\nexport function echo(x) {return x}\n"
  put("src/lib.js", js)
  config("error", { typescript: { api: "src/lib.js", npm: { imported: { package: "test-lib", exports: ["generic"] } },
    fallback: "error" }, compilerOptions: { version: "2.4.21" } })
  const kotlin = `
    @file:OptIn(kotlin.js.ExperimentalJsExport::class)
    package test
    import dev.kjs.tables.echo as local
    import dev.kjs.npm.imported.generic as dependency
    @dev.kjs.JsSignature("${signature}")
    fun annotated(x: dynamic): dev.kjs.jsinfer = x
    @JsExport fun result(): Int {
        val first: Int = local(3)
        val second: Int = dependency(5)
        val third: Int = annotated(8)
        return first + second + third
    }
  `
  put("src/Main.kt", kotlin)
  await compile()
  assert.equal((await import(path("dist/app.mjs"))).result(), 16)
  assert.deepEqual(routes().filter(r => r.route === "local").map(r => r.result), ["int", "int", "int"])
  assert.equal(read(path("src/lib.js")), js)
  put("src/Main.kt", kotlin + `
    fun wrong() {
        local("wrong")
        dependency("wrong")
        annotated("wrong")
    }
  `)
  await assert.rejects(compile, error => {
    assert.equal(error.message.match(/TS2345.*"wrong".*number/g)?.length, 3, error.message)
    return true
  })
})

test("local records, TS callbacks, Vue brands, deferred members and single-pass lowering", async t => {
  const { path, put, compile, routes } = fixture(t, true)
  const check = () => assert.match(execFileSync(process.execPath, [path("run.mjs")], { encoding: "utf8" }), /ada -> grace/)
  await compile()
  check()
  const calls = routes()
  assert.ok(calls.some(r => r.name === "record" && r.route === "local"))
  assert.ok(calls.some(r => r.name === "select" && r.route === "local" && r.result === "context"))
  for (const name of ["ref", "computed", "watch", "unref"]) {
    const used = calls.filter(r => r.name === "vue." + name && r.route !== "cache")
    assert.ok(used.length > 0 && used.every(r => r.route === "local"), JSON.stringify(used))
    if (name === "computed" || name === "watch") assert.ok(used.some(r => r.result === "context"))
  }
  assert.ok(!calls.some(r=>["typescript","member","expand","dynamic"].includes(r.route)), JSON.stringify(calls))
  assert.ok(!calls.some(r => r.stage === "materialize"))
  assert.equal(hasProjection(path(".kjs/current/types.klib")), false)
  const declarations = linkedOutput(path("dist/types.d.mts"))
  const js = linkedOutput(path("dist/types.mjs"))
  assert.doesNotMatch(js, /IrLinkageError|Shape_[0-9a-f]{24}/)
  assert.match(js, /\.greet\(name, 'ok'\)/)
  await compile()
  check()
  assert.ok(routes().every(r => r.stage === "resolve"))
  assert.equal(hasProjection(path(".kjs/current/types.klib")), false)
  assert.equal(linkedOutput(path("dist/types.d.mts")), declarations)
  // Force every call, including the object constructor and nested hand-offs,
  // through TS. This checks the protocol in addition to the local rules.
  process.env.KJS_INFERENCE_MODE = "checker"
  await compile()
  check()
  assert.equal(linkedOutput(path("dist/types.d.mts")), declarations)
  assert.ok(!routes().some(r => ["prepared", "local", "dynamic"].includes(r.route)))
  delete process.env.KJS_INFERENCE_MODE
  put("src/Bad.kt", `
    package types
    import dev.kjs.tables.*
    import dev.kjs.npm.vue.*
    fun bad() {
        val row = record("name" to "X", "rank" to 4)
        echo(row).name = 4
        freeze(row).rank = 5
        propertyOf(row, "missing")
        read(row, "missing")
        val ref = ref("abc")
        ref.value = 5
        val result = computed({ ref.value })
        result.value = "X"
        echo(result).value = "X"
        watch(result, { current, old ->
            val bad: Boolean = current
            val wrong: Int = old
        })
        val node = app()
        val bad: Double = node.child.child.name
        node.child.missing
        node.greet(42.0)
        describe(record("name" to "Kai", "address" to record("tonw" to 5)))
        describe(record("address" to record("town" to "HK")))
        describe(record("name" to 3, "address" to record("town" to "HK")))
        val rows = arrayOf(row, record("name" to "Bob"))
        rows[0].rank
        val restricted = arrayOf(freeze(row), record("name" to "Bob"))
        restricted[0].name = "Eve"
        val mixed = arrayOf(row, record("name" to 3))
        mixed[0].name = "Fail"
        val entry = entries()[0]
        entry.age
        matchEntry(entry, "team")?.age
    }
  `)
  await assert.rejects(compile, error => {
    const log = error.message
    assert.equal(log.match(/'val' cannot be reassigned/g)?.length, 5, log)
    assert.equal(log.match(/unresolved reference 'age'/gi)?.length, 2, log)
    assert.match(log, /unresolved reference 'rank'/i)
    assert.equal(log.match(/TS2345.*missing/g)?.length, 2, log)
    assert.match(log, /expected 'Boolean', actual 'String'/)
    assert.match(log, /expected 'Int', actual 'String'/)
    assert.match(log, /unresolved reference 'missing'/i)
    assert.match(log, /TS2345.*number.*string/)
    assert.match(log, /Missing required property 'address.town'.*tonw/)
    assert.match(log, /Missing required property 'name'/)
    assert.match(log, /Property 'name'.*number.*string/)
    return true
  })
  check() // A failed build cannot replace the last working JS.
})

test("Vue generics and both callback phases need no checker, including nested and writable wrappers", async t => {
  const { path, put, compile, routes } = fixture(t,true)
  const env = JSON.parse(read(path("kotlin.json")))
  env.typescript.fallback = "error"
  env.typescript.npm.vue.push("shallowRef","isRef","toValue","toRef","toRefs","readonly","watchEffect",
    "useModel","defineModel")
  put("kotlin.json",env)
  const file = name => read(join(repo,"integration/generics",name + ".kt"))
  put("src/Vue.kt",file("Vue"))
  put("src/Arrays.kt",file("Arrays"))
  put("src/Callable.kt",file("Callable"))
  await compile()
  const calls = routes()
  assert.ok(calls.every(r=>["cache","prepared","local"].includes(r.route)),JSON.stringify(calls))
  for (const name of env.typescript.npm.vue) assert.ok(calls.some(r=>r.name==="vue."+name),name)
  for (const name of ["watch","computed"]) {
    assert.ok(calls.some(r=>r.name==="vue."+name && r.route==="local" && r.result==="context"),name)
  }
  const { nextTick, createSSRApp, h } = await import("vue")
  const { renderToString } = await import("@vue/server-renderer")
  async function exerciseOperators(mod) {
    assert.equal(mod.runEffects(),"5/12/8/12")
    const html = await renderToString(createSSRApp({
      props:["name","count"],
      setup() {
        const value=mod.runModels()
        return () => h("span",value)
      }
    }))
    assert.equal(html,"<span>ADA/3</span>")
  }
  await exerciseOperators(await import(path("dist/types.mjs")))
  const {genericViews,dataClassViews,syncOptions,watchArrays,inlineGetter} = await import(path("dist/types.mjs"))
  assert.equal(dataClassViews(),"Ada/3/Bob")
  assert.equal(inlineGetter(),"20/10/20/undefined")
  assert.equal(syncOptions(),"7/7")
  const w = watchArrays()
  assert.deepEqual(w.log,["list/3/0","proxy/3/-1"])
  w.first.value = 5
  await nextTick()
  const changes = ["list/3/0","proxy/3/-1","list/7/2","proxy/7/2","inline/4"]
  assert.deepEqual(w.log,changes)
  w.close()
  w.first.value++
  await nextTick()
  assert.deepEqual(w.log,changes)
  const state = genericViews()
  assert.deepEqual(state.log,[3])
  state.change()
  await nextTick()
  assert.equal(state.total.value,8)
  assert.deepEqual(state.log,[3,11])
  assert.deepEqual(state.strings,["2 -> 7"])
  state.dispose()
  assert.deepEqual(state.log,[3,11,-5])
  state.count.value++
  await nextTick()
  assert.deepEqual(state.log,[3,11,-5])
  await compile()
  assert.ok(routes().every(r=>r.stage==="resolve"))
  assert.ok(routes().every(r=>["cache","prepared","local"].includes(r.route)),JSON.stringify(routes()))
  assert.equal((await import(path("dist/types.mjs")+"?second")).syncOptions(),"7/7")
  await exerciseOperators(await import(path("dist/types.mjs")+"?second"))
  put("src/NotRunner.kt",`
    package types
    import dev.kjs.npm.vue.*
    fun badInputs() {
        val f: () -> String = { "ordinary" }
        stop(f)
        val n = effect { 2 }
        val mismatch: String = n()
        val model = useModel(record("name" to "Ada"), "name")
        model.value = 7
        useModel(record("name" to "Ada"), "missing")
    }
  `)
  await assert.rejects(compile,e=>{
    assert.match(e.message,/TS2345 Expected .*ReactiveEffectRunner.*effect/)
    assert.match(e.message,/expected 'String', actual 'Int'/)
    assert.match(e.message,/assignment type mismatch.*Int.*String/)
    assert.match(e.message,/TS2345.*"missing"/)
    assert.doesNotMatch(e.message,/needs TypeScript|service unavailable|exception:/i)
    return true
  })
  put("src/NotRunner.kt","package types")
  put("src/Bad.kt",file("Bad"))
  await assert.rejects(compile, error=>{
    const log=error.message
    assert.doesNotMatch(log,/needs TypeScript|service unavailable|exception:/i)
    assert.match(log,/unresolved reference 'value'.*Int/i)
    assert.match(log,/expected 'String', actual 'Int'/)
    assert.match(log,/expected 'Boolean', actual 'Int'/)
    assert.equal(log.match(/expected 'Int', actual 'Int\?'/g)?.length,3,log)
    assert.equal(log.match(/TS2345.*'flush'/g)?.length,2,log)
    assert.match(log,/TS2345.*"syncc"/)
    assert.match(log,/TS2345.*not assignable to object/)
    assert.match(log,/TS2345.*object.*not assignable.*number/)
    assert.match(log,/TS2322 Cannot assign object/)
    assert.match(log,/TS2769.*vue.watch/)
    assert.equal(log.match(/TS2769.*vue.computed/g)?.length,2,log)
    assert.equal(log.match(/'val' cannot be reassigned/g)?.length,3,log)
    assert.equal(log.match(/assignment type mismatch.*String.*Int/g)?.length,2,log)
    assert.match(log,/assignment type mismatch.*String.*Reader/i)
    assert.match(log,/unresolved reference 'missing'.*Reader/i)
    return true
  })
})

test("string indices, callable records, literal events and rest arguments work with a single shared carrier", async t => {
  const { path, put, config, compile, routes } = fixture(t)
  put("package.json",{name:"type-operators",private:true,type:"module",dependencies:{vue:"3.5.44"}})
  const files = name => read(join(repo,"integration/generics",name))
  const example = read(join(repo,"examples/type-system/src/Types.kt"))
  put("src/Factory.kt","package types\nimport dev.kjs.*\n"+
    example.slice(example.indexOf("@JsSignature"),example.indexOf('@JsSignature("<T, K')))
  put("src/api.ts",files("operators.ts"))
  put("src/Main.kt",files("Operators.kt"))
  const vue = ["mergeProps","guardReactiveProps","useSlots","defineSlots","defineEmits","useCssModule","useAttrs","withDefaults"]
  config("error",{typescript:{api:"src/api.ts",npm:{vue},fallback:"error"}})
  const { createSSRApp, h } = await import("vue")
  const { renderToString } = await import("@vue/server-renderer")
  async function verify(id) {
    await compile()
    const log = routes()
    assert.ok(!log.some(r=>["typescript","error","expand","member","failure"].includes(r.route)),JSON.stringify(log))
    assert.ok(log.every(r=>r.stage==="resolve"))
    const mod = await import(path("dist/app.mjs")+"?"+id)
    assert.equal(mod.dictionaries(),"Ada/Ada/x/2/5/9/9/true/abc!/4")
    assert.equal(mod.callOperators(),"read/1/test||2|y|1|7|renamed")
    const child = { setup(){
      const size=mod.slotReader()
      return ()=>h("span",String(size()))
    }}
    const html = await renderToString(createSSRApp({
      render(){return h(child,null,{default:(text,n)=>[h("b",text),h("i",String(n))]})}
    }))
    assert.equal(html,"<span>2</span>")
    assert.doesNotMatch(linkedOutput(path("dist/app.mjs")),/IrLinkageError|\.invoke\(/)
  }
  await verify("erase")
  put("src/Spread.kt",`
    @file:OptIn(kotlin.js.ExperimentalJsExport::class)
    package types
    import dev.kjs.tables.*
    @JsExport fun spread():String {
      val values = arrayOf("two","three")
      return variadic()("one",*values)
    }
  `)
  await verify("spread")
  assert.equal((await import(path("dist/app.mjs")+"?spread")).spread(),"one/two/three")
  put("src/Main.kt",files("BadOperators.kt"))
  await assert.rejects(compile,error=>{
    const msg=error.message
    assert.doesNotMatch(msg,/needs TypeScript|service unavailable|exception:/i)
    assert.match(msg,/no 'set' operator/i)
    assert.match(msg,/TS2540.*name/)
    assert.match(msg,/primitive\(\)\[true\]/)
    assert.match(msg,/TS2322.*invalid.*number/)
    assert.match(msg,/TS2345.*"xx".*"save".*"paste"/)
    assert.equal(msg.match(/TS2345 Cannot pass/g)?.length,4,msg)
    assert.match(msg,/expected 'Int', actual 'String'/)
    assert.equal(msg.match(/'val' cannot be reassigned/g)?.length,2,msg)
    assert.match(msg,/TS2345.*active/)
    return true
  })
  put("tsconfig.json",{compilerOptions:{strict:true,noUncheckedIndexedAccess:true},include:["src"]})
  put("src/Main.kt",`
    package types
    import dev.kjs.tables.*
    fun checkOptions() {
      val d=dictionary()
      val ok:String?=d["key"]
      val wrong:String=d["key"]
      val named:String=mixed()["name"]
      val n:Int=open(2)["key"]
      d["key"]=null
    }
  `)
  await assert.rejects(compile,e=>{
    assert.equal(e.message.match(/initializer type mismatch/g)?.length,2,e.message)
    assert.match(e.message,/expected 'String', actual 'String\?'/)
    assert.match(e.message,/expected 'Int', actual 'Int\?'/)
    assert.match(e.message,/null cannot be a value of a non-null type/)
    return true
  })
})

test("declaration origins survive type argument transfer, named component views and method calls", async t => {
  const { path, put, compile, routes } = fixture(t,true)
  const env=JSON.parse(read(path("kotlin.json")))
  env.typescript.npm.vue.push("createRenderer","createApp","defineComponent",
    "hydrateOnIdle","hydrateOnInteraction","withScopeId")
  put("kotlin.json",env)
  put("src/api.ts",read(path("src/api.ts"))+`
    import type * as V from "vue"
    // ESM instantiates every static import, even those referenced only by
    // an unused Kotlin function. Keep the type probes valid at runtime.
    export function opts(): V.RendererOptions<Node,Element> {throw Error("unexpected renderer")}
    export function container(): Element {throw Error("unexpected renderer")}
    const marker:unique symbol = Symbol("src")
    export interface Source<T> { readonly [marker]: true; label:string }
    export interface Target<T> { check(value:T, tag?:string): boolean; name:string }
    export function source():Source<string> {return {label:"kjs",[marker]:true}}
    export function redirect<V>(input:Source<V>):Target<V> {
      return {name:input.label, check(value){return !!value}}
    }
    export function optional(): (name:string, times?:number, upper?:boolean)=>string {
      return (name,n=1,upper=false) => upper ? name.repeat(n).toUpperCase() : name.repeat(n)
    }
  `)
  const source=`
    @file:OptIn(kotlin.js.ExperimentalJsExport::class)
    package types
    import dev.kjs.npm.vue.*
    import dev.kjs.tables.*
    @JsExport fun surface():String {
        val proxy = redirect(source())
        val label: String = proxy.name
        val value: Boolean = proxy.check(label)
        val component = defineComponent(record("name" to "Shelf"))
        val name: String? = component.name
        val version: String = createApp(component).version
        val fn = optional()
        val one: String = fn("abc")
        val two: String = fn("x",2.0)
        val three: String = fn("a",2.0,true)
        val scope = withScopeId("scope")
        val keep: () -> Int = { 3 }
        val wrapped = scope(keep)
        check(wrapped.asDynamic()() == 3)
        val idle = hydrateOnIdle(20.0)
        val stop: (() -> Unit)? = idle({ error("cancelled") },{ _ -> })
        stop?.invoke()
        val interact = hydrateOnInteraction("click")
        val done = interact({ error("no input") },{ _ -> })
        done?.invoke()
        val r = effect { label }
        val dirty: Boolean = r.effect.dirty
        check(!dirty)
        return "$label/$value/$name/$version/$one/$two/$three"
    }
    private fun render() {
        val renderer = createRenderer(opts())
        val unit: Unit = renderer.render(null,container())
    }
  `
  put("src/Surface.kt",source)
  for(const mode of ["initial","rebuild"]){
    await compile()
    const { version }=await import("vue")
    assert.equal((await import(path("dist/types.mjs")+"?"+mode)).surface(),"kjs/true/Shelf/"+version+"/abc/xx/AA")
    const log=routes().filter(r=>r.stage==="resolve")
    for(const name of ["vue.createRenderer","redirect"])assert.ok(log.some(r=>r.name===name&&r.route==="local"))
    assert.ok(log.some(r=>r.name.endsWith(".render")&&r.route==="typescript"))
    assert.ok(log.some(r=>r.route==="member") && log.some(r=>r.route==="expand"))
  }
  put("src/Surface.kt",source.replace("null,container()","null,false")
    .replace("proxy.check(label)","proxy.check(2)").replace('fn("abc")','fn("abc",true)'))
  await assert.rejects(compile,error=>{
    assert.match(error.message,/TS2345.*boolean.*Element/)
    assert.match(error.message,/TS2345.*not assignable.*string/)
    assert.match(error.message,/argument type mismatch.*Boolean.*Double/)
    return true
  })
})

test("a later checker request can reuse a wrapper projected by the JVM", async t => {
  const { path, put, compile, routes } = fixture(t,true)
  // Import types exceed the local expression subset. The worker needs the
  // public application including its symbol keys, not just { value: ... }.
  put("src/api.ts",read(path("src/api.ts")) + `
    export function branded<T>(s: import("vue").Ref<T>): T { return s.value }
    export function nestedBrand<T>(s: { wrapped: import("vue").ComputedRef<T> }): T { return s.wrapped.value }
  `)
  put("src/Handoff.kt",`
    @file:OptIn(kotlin.js.ExperimentalJsExport::class)
    package types
    import dev.kjs.npm.vue.*
    import dev.kjs.tables.*
    @JsExport fun handoff(): String {
        val one = ref(3)
        val two = computed { one.value.toString() }
        val id: Int = branded(one)
        val result: String = nestedBrand(record("wrapped" to two))
        val marker = two.effect
        val same: Boolean = marker.value == result
        return id.toString() + "/" + result + "/" + same
    }
  `)
  await compile()
  assert.equal((await import(path("dist/types.mjs"))).handoff(),"3/3/true")
  const log = routes()
  assert.deepEqual(log.filter(r=>r.route==="typescript").map(r=>r.name).sort(),["branded","nestedBrand"])
  assert.equal(log.filter(r=>r.route==="member").length,1)
  assert.ok(!log.some(r=>r.route==="dynamic"))
  put("src/Fake.kt",`
    package types
    import dev.kjs.tables.branded
    fun fake() = branded(record("value" to 7))
  `)
  await assert.rejects(compile,/TS2345.*Ref/)
})

test("unrelated generic wrappers retain type arguments, symbols and unresolved siblings independently", async t => {
  const { path, put, config, compile, routes } = fixture(t)
  config("error")
  put("src/api.ts",read(join(repo,"integration/generics/models.ts")))
  const source=`
    @file:OptIn(kotlin.js.ExperimentalJsExport::class)
    import dev.kjs.tables.*
    @JsExport fun run(): String {
        val wrapped = cell(2)
        val id: Int = unwrap(wrapped)
        wrapped.current = id + 1
        val text = memo { "n=" + wrapped.current }
        val known: String = text.current
        val result: String = unwrap(text)
        val box = envelope(wrapped.current)
        val n: Int = box.value
        val task: kotlin.js.Promise<String> = text.task
        val extra: kotlin.js.Promise<Int> = box.more
        val simple: Int = mixed(n).item
        val display = panel(n)
        val shown: Int = display.current
        check(shown == simple)
        var log = ""
        val off = listen(text) { a, b -> log = a.uppercase() + b.lowercase() }
        off()
        return known + "/" + result + "/" + log + "/" + n
    }
  `
  put("src/Main.kt",source)
  await compile()
  assert.equal((await import(path("dist/app.mjs"))).run(),"n=3/n=3/N=3n=3/3")
  assert.ok(routes().every(r=>r.route==="local"||r.route==="cache"),JSON.stringify(routes()))
  put("src/Main.kt",source+`
    fun wrong() {
        cell(2).current = "wrong"
        memo { "x" }.current = "wrong"
        val bad: Boolean = unwrap(cell("x"))
        val wrong: kotlin.js.Promise<Int> = envelope("ok").more
        val variant = mixed(42).mode
        val extra = panel(42).byKey
        mixed(1).item = 2
    }
  `)
  await assert.rejects(compile, error=>{
    assert.match(error.message,/assignment type mismatch.*String.*Int/)
    assert.match(error.message,/'val' cannot be reassigned/)
    assert.match(error.message,/expected 'Boolean', actual 'String'/)
    assert.match(error.message,/Promise<Int>.*Promise<String>/)
    assert.doesNotMatch(error.message,/Member (more|task) needs TypeScript/)
    assert.match(error.message,/Member mode needs TypeScript/)
    assert.match(error.message,/Member byKey needs TypeScript/)
    return true
  })
  config()
  const late = source.replace("var log", `val label: String = display.format(n)
        check(label == "3")
        var log`)
  put("src/Main.kt",late)
  await compile()
  assert.equal((await import(path("dist/app.mjs")+"?late")).run(),"n=3/n=3/N=3n=3/3")
  assert.equal(routes().filter(r=>r.route==="member").length,1,JSON.stringify(routes()))
  assert.deepEqual(routes().filter(r=>r.route==="typescript").map(r=>r.name.split(".").at(-1)),["format"])
  assert.ok(!routes().some(r=>r.route==="dynamic"))
  put("src/Main.kt",late.replace("display.format(n)",'display.format("bad")'))
  await assert.rejects(compile,/TS2345/)
  config("dynamic")
  put("src/Main.kt",source.replace("var log","val tag = mixed(n).mode\n        var log"))
  await compile()
  assert.ok(!routes().some(r=>["typescript","member","expand"].includes(r.route)))
})

test("per-environment fallback distinguishes invalid calls from unsupported computations", async t => {
  const { root, put, config, compile, routes } = fixture(t)
  put("src/api.ts", `
    export function choose(x:"a"):string
    export function choose(x:string):number
    export function choose(x:string): string | number { return x === "a" ? "ok" : 1 }
    export function strict<T, K extends keyof T>(record: T, key: K): T[K] {return record[key]}
    export function hasName() { return {name:"Ada"} }
    export function maybe<T extends string>(v:T): {known:string; task:Promise<T>; complex:string|number} {
      return {known:v,task:Promise.resolve(v),complex:v}
    }
  `)
  const source = `
    @file:OptIn(kotlin.js.ExperimentalJsExport::class)
    package policy
    import dev.kjs.tables.*
    @JsExport fun demo(): String = choose("a")
  `
  put("src/App.kt", source)
  config()
  assert.equal(projectAt(root).fallback, "typescript")
  await compile()
  assert.ok(routes().some(r => r.name === "choose" && r.route === "typescript"))
  config("error")
  await assert.rejects(compile, /choose needs TypeScript.*ambiguous overload/)
  config("dynamic")
  await compile()
  assert.ok(routes().some(r => r.route === "dynamic"))
  put("src/App.kt", source + `
    fun errors(input: String) {
        strict(hasName(), "notAKey")
        choose(false)
        maybe(input).complex.someUnmappedMember()
        maybe(input).task.notAPromiseMethod()
        maybe(input).known = 23
    }
  `)
  await assert.rejects(compile, error => {
    assert.match(error.message, /TS2345.*notAKey/)
    assert.match(error.message, /TS2769/)
    assert.match(error.message, /assignment type mismatch.*String/i)
    assert.doesNotMatch(error.message, /unresolved reference 'someUnmappedMember'/i)
    assert.match(error.message, /unresolved reference 'notAPromiseMethod'/i)
    return true
  })
  assert.ok(!routes().some(r => r.route === "typescript"))
  put("src/App.kt", source + `
    @dev.kjs.JsSignature("(x: DoesNotExist): string")
    fun broken(x: dynamic): dev.kjs.jsinfer = x
    fun invalid() = broken(1)
  `)
  await assert.rejects(compile, /TS2304.*DoesNotExist/)
  config("unsafe")
  assert.throws(() => projectAt(root), /fallback|allowed values/)
})

test("on the local-only path: optional vs nullable, explicit type arguments, rest and defaults", async t => {
  const { path, put, config, compile, routes } = fixture(t)
  config("error")
  put("src/api.ts", `
    export function opts(): {optional?: number; explicit?: number|undefined; nullable: number|null; undef: number|undefined} {
      return { nullable:null, undef:undefined }
    }
    export function defaulted(s: string = "ok") { return s }
    export function undef(x: undefined) { return "undef" }
    export function absent(): undefined { return undefined }
    export function optionalNumber(x: number | undefined): string { return String(x) }
    export function missing(x: null) { return "null" }
    export function mystery(): unknown { return "hello" }
    export function echo<T>(value: T): T { return value }
    export function last<A,B>(first: A, second: B): B { return second }
    export function get<T,K extends keyof T>(obj: T, key: K): T[K] { return obj[key] }
    export function plus(a:number,...rest:number[]) { return rest.reduce((sum,n) => sum + n, a) }
    interface Box<T, S> {get value(): T; set value(v: S)}
    export function numeric(): Box<string, number> {
      let text = ""
      return { get value(): string {return text}, set value(v: number) {text = String(v)} }
    }
    export function either(): Box<string, number | string> {
      let text = ""
      return { get value(): string {return text}, set value(v: number | string) {text = String(v)} }
    }
  `)
  const source = `
    @file:OptIn(kotlin.js.ExperimentalJsExport::class)
    package types
    import dev.kjs.tables.*
    import dev.kjs.JsSignature as Signature
    import dev.kjs.jsinfer
    data class Item(val name: String, var count: Int)
    class Box<T>(val item: T)
    @Signature("<T>(): { values: T[] }")
    fun <T> empty(): jsinfer = js("({ values: [] })")
    @JsExport fun run(): String {
        val x = opts()
        val n: Double? = x.optional
        val local = x.optional
        val emptyValue = absent()
        check(optionalNumber(local) == "undefined")
        check(undef(emptyValue) == "undef")
        x.explicit = undefined
        val y: Double? = x.undef
        val c: Double? = x.nullable
        x.nullable = null
        x.optional = plus(2.0, 1.0)
        x.undef = undefined
        val value: Any? = mystery()
        val list: Array<String> = empty<String>().values
        val item = Item("Ada", 3)
        val original = echo(item)
        val number: Box<Int> = last(item, Box(42))
        val string: Box<String> = last(item, Box("text"))
        original.count += 1
        check(item === original && item.count == 4)
        val named: String = get(item, "name")
        val count: Int = get(original, "count")
        check(named == "Ada" && count == 4)
        check(number.item == 42 && string.item.uppercase() == "TEXT")
        val one = numeric()
        val two = either()
        one.value = 42.0
        two.value = 3.0
        check(one.value + two.value == "423")
        two.value = "abc"
        check(two.value.uppercase() == "ABC")
        return list.size.toString() + undef(undefined) + missing(null) + defaulted() + defaulted(undefined) + (value as String)
    }
  `
  put("src/App.kt", source)
  await compile()
  assert.equal((await import(path("dist/app.mjs"))).run(), "0undefnullokokhello")
  assert.ok(routes().every(r => ["local", "prepared", "plan", "cache"].includes(r.route)))
  // Public signatures retain row metadata without materializing an interface.
  put("src/App.kt", source + "\nfun exposed() = opts()\n")
  await compile()
  assert.ok(routes().every(r => r.stage === "resolve"))
  assert.equal(hasProjection(path(".kjs/current/app.klib")), false)
  const binary = unzipSync(readFileSync(path(".kjs/current/app.klib")))
  const index = JSON.parse(Buffer.from(binary["default/resources/kjs/projections.json"]).toString())
  assert.ok(index.symbols.some(s=>s.name.endsWith("exposed") && s.types.length))
  assert.doesNotMatch(linkedOutput(path("dist/app.mjs")), /KjsUndefined|KjsNullish|IrLinkageError/)
  put("tsconfig.json", {compilerOptions:{strict:true,exactOptionalPropertyTypes:true,noUnusedLocals:true},include:["src"]})
  put("src/App.kt", source + `
    fun bad() {
        val x = opts()
        x.optional = null
        x.optional = undefined
        val n: Double? = null
        x.undef = n
        x.explicit = undefined
        x.undef = null
        x.nullable = undefined
        defaulted(null)
        undef(null)
        missing(undefined)
        val wrong: Array<Int> = empty<String>().values
        mystery().notAllowed
        numeric().value = "invalid"
        either().value = false
        val read: Double = either().value
        val wrongBox: Box<Int> = last(Item("A", 1), Box("x"))
        get(Item("A", 1), "missingKey")
    }
  `)
  await assert.rejects(compile, error => {
    assert.equal(error.message.match(/TS2322 Cannot assign/g)?.length, 6, error.message)
    assert.match(error.message, /TS2322 Cannot assign number \| null to number \| undefined/)
    assert.match(error.message, /TS2322 Cannot assign boolean/)
    assert.match(error.message, /assignment type mismatch.*String.*Double/)
    assert.match(error.message, /initializer type mismatch.*Double.*String/)
    assert.equal(error.message.match(/TS2345 Argument/g)?.length, 4, error.message)
    assert.match(error.message, /Array<Int>.*Array<String>/)
    assert.match(error.message, /notAllowed.*Any\?/)
    assert.match(error.message, /Box<Int>.*Box<String>/)
    assert.match(error.message, /TS2345.*missingKey.*name.*count/)
    return true
  })
})
