import assert from "node:assert/strict"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { build } from "vite"
import vue from "@vitejs/plugin-vue"
import { createSSRApp } from "vue"
import { renderToString } from "@vue/server-renderer"
import { kotlinJs } from "../tool/vite.mjs"
import { compileProject } from "../tool/compile.mjs"
import { developmentSession, projectAt } from "../tool/index.mjs"
import { projectApi } from "../tool/api.mjs"
import { bindingLocations } from "../tool/bindings.mjs"
import { npmBindingFixture, npmDslFixture } from "../scripts/npm-binding-fixture.mjs"
import { projectionLibraries } from "../tool/klib.mjs"

const repo = resolve(import.meta.dirname,"..")
const demo = join(repo,"examples/vue-bindings")
const read = path => readFileSync(path,"utf8")
const source = read(join(demo,"src/App.kt"))
const card = read(join(demo,"src/components/BookCard.vue"))
const config = JSON.parse(read(join(demo,"kotlin.json")))
function fixture(t) {
  mkdirSync(join(repo,".kjs"),{recursive:true})
  const root = mkdtempSync(join(repo,".kjs/binding-test-"))
  const path = name => join(root,name)
  const put = (name,text) => {
    mkdirSync(dirname(path(name)),{recursive:true})
    writeFileSync(path(name),typeof text==="string" ? text : JSON.stringify(text))
  }
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for (const name of ["package.json","kotlin.json","src/catalog.ts","src/components/BookCard.vue"])
    cpSync(join(demo,name),path(name))
  return {root,path,put}
}

test("plugin discovery is independent of JVM plugins and components share views, not runtime symbols",t=>{
  const {root,put}=fixture(t)
  put("src/components/Other.vue",card)
  put("src/Demo.kt","import `components/BookCard.vue`.default as A\nimport `components/Other.vue`.default as B")
  const api=()=>projectApi(projectAt(root))
  const data=api()
  const [a,b]=data.bindings
  assert.notEqual(a.origin,b.origin)
  assert.equal(a.view,b.view)
  assert.equal(data.context.bindings.filter(b=>b[0]==="projection").length,1)
  put("src/components/Other.vue",card.replace("disabled?: boolean","extra: string"))
  assert.notEqual(api().bindings[1].view,b.view)
  put("kotlin.json",{...config,plugins:[]})
  assert.throws(api,/No kjs plugin/)
  put("kotlin.json",{...config,plugins:["@kjs-example/vue-bindings"]})
  assert.equal(api().bindings[0].view,a.view)
  put("src/Demo.kt","import `../BookCard.vue`.default as Bad")
  assert.throws(api,/Invalid JS module/)
})

test("component parameter locations follow physical UTF-16 tokens without changing the view or ABI",t=>{
  const {root,put,path}=fixture(t)
  const source=read(join(repo,"examples/idea-references/slots/components/Records.vue"))
  const script="src/components/Records.vue"
  put("src/Use.kt","import `components/Records.vue`.default as Table")
  const load=text=>{
    put(script,text)
    const api=projectApi(projectAt(root),undefined,{idea:true})
    const binding=api.bindings.find(b=>b.source.file===path(script))
    const points=bindingLocations(binding)
    const normalized=text.replaceAll("\r\n","\n")
    for(const [name,token] of [["rows","rows"],["rowKey","rowKey"],["onSelect","select"],["slotCell","cell"]]) {
      const point=points.find(p=>p.member===name)
      assert.equal(point.file,path(script))
      assert.equal(point.identifier,token)
      assert.equal(normalized.slice(point.offset,point.offset+token.length),token)
      assert.equal(point.offset,normalized.indexOf(token,name==="onSelect"?normalized.indexOf("defineEmits"):0))
    }
    return {view:binding.view,abi:api.context.bindings}
  }
  const before=load(source)
  assert.deepEqual(load("<!-- 📚 -->\r\n"+source.replaceAll("\n","\r\n")),before)
})

test("a standalone JS value keeps its original members and a plugin-defined invoke without Vue",async t=>{
  const {root,put,path}=fixture(t)
  put("package.json",{name:"plain",type:"module",dependencies:{labels:"1.0.0"}})
  put("kotlin.json",{name:"plain",platform:["kotlin","es"],output:{type:"library",dir:"dist"}})
  put("node_modules/labels/package.json",{name:"labels",version:"1.0.0",kjs:{format:1,plugins:["./index.mjs"]}})
  put("node_modules/labels/index.mjs",`import {join} from "node:path"
    export default {
      name:"label",
      resolveId({specifier,roots}) { if(specifier==="badge.js")return join(roots[0],specifier) },
      load() { return {exports:{default:{valueType:["record","",["val","meta",["record","",["val","prefix",["string",""]]]]]}}} },
      transform(symbol) { return {...symbol,metadata:{decorate:true}} },
      generate(symbol) { if (symbol.metadata.decorate) return {invoke:{operation:"append",parameters:[{name:"text",type:["string",""]}]}} },
      lowerings:{append:{adapter:"label.append",result:"kotlin.String"}},
      kotlin:"package label\\ninternal fun append(value: dev.kjs.jsinfer, props: dynamic): String = value.asDynamic().meta.prefix + props.text"
    }`)
  put("src/badge.js",'export default {meta:{prefix:"@"}}')
  put("src/Demo.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
    import \`badge.js\`.default as badge
    fun <T> forward(x:T)=x
    @JsExport fun run():String = forward(badge).meta.prefix + forward(badge)(text = "Ada")`)
  await compileProject(root)
  const app=await import(pathToFileURL(path("dist/plain.mjs")))
  assert.equal(app.run(),"@@Ada")
  put("node_modules/labels/duplicate.mjs",`export default {name:"second",
    lowerings:{append:{adapter:"label.append",result:"kotlin.String"}},
    generate(){return {invoke:{operation:"append",parameters:[]}}}}`)
  put("node_modules/labels/package.json",{name:"labels",version:"1.0.0",kjs:{format:1,plugins:["./index.mjs","./duplicate.mjs"]}})
  assert.throws(()=>projectApi(projectAt(root)),/Ambiguous invoke/)
  put("kotlin.json",{name:"plain",platform:["kotlin","es"],trustedPlugins:[]})
  assert.throws(()=>projectAt(root),/trustedPlugins/)
})

test("a DSL projection provides a generic trailing receiver and a chainable result without Vue",async t=>{
  const {root,put,path}=fixture(t)
  put("package.json",{name:"plain",type:"module",dependencies:{labels:"1.0.0"}})
  put("kotlin.json",{name:"plain",platform:["kotlin","es"],output:{type:"library",dir:"dist"}})
  put("node_modules/labels/package.json",{name:"labels",version:"1.0.0",kjs:{format:1,plugins:["./index.mjs"]}})
  put("node_modules/labels/index.mjs",`import {join} from "node:path"
    export default {
      name:"labels",
      resolveId({specifier,roots}) { if(specifier==="badge.js")return join(roots[0],specifier) },
      load() { return {exports:{default:{valueType:["record",""]}}} },
      generate() { return {invoke:{operation:"append",generics:[{name:"T"}],
        parameters:[{name:"item",type:["param","T"]},{name:"after",optional:true,type:["function","",["void",""]]}]}} },
      lowerings:{append:{adapter:"labels.append",result:"kotlin.String"}},
      projectDsl(value,{packageName,kotlin}) {
        return {result:"Label",adapter:"decorate",
          trailing:{name:"block",type:kotlin(packageName+".Block",["param","T"])},
          declarations:[
            "class Label(val value:String) { fun done()=value }",
            "class Scope<T>(val item:T)",
            "fun interface Block<T> { fun Scope<T>.applyLabel():String }",
            "internal fun decorate(badge:dev.kjs.jsinfer,props:dynamic):Label {",
            "  val scope = Scope<Any?>(props.item)",
            "  val block = props.block.unsafeCast<Block<Any?>>()",
            "  return Label(badge.asDynamic().prefix + with(block) { scope.applyLabel() })",
            "}"
          ].join("\\n")}
      }
    }`)
  put("src/badge.js",'export default {prefix:"@"}')
  const program=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
    import \`badge.js\`.default as badge
    class Person(val name:String)
    private fun <T> forward(x:T)=x
    @JsExport fun run():String = forward(badge)(item = Person("Ada")) { item.name }.done()`
  put("src/Demo.kt",program)
  await compileProject(root)
  assert.equal((await import(pathToFileURL(path("dist/plain.mjs")))).run(),"@Ada")
  put("src/Demo.kt",program.replace("item.name","item.missing"))
  await assert.rejects(compileProject(root),/missing/)
})

test("plugin public values preserve the original export and cross-file generic factory identity",async t=>{
  const {root,path,put}=fixture(t)
  put("package.json",{name:"producer",type:"module",dependencies:{views:"1.0.0"}})
  put("kotlin.json",{name:"producer",platform:["kotlin","es"],output:{type:"library",dir:"dist"}})
  put("node_modules/views/package.json",{name:"views",version:"1.0.0",kjs:{format:1,plugins:["./index.mjs"]}})
  put("node_modules/views/index.mjs",`export default {
    name:"views",
    projectExports({files}) {
      const record=files.find(f=>f.file.endsWith("Maker.kt"))?.read().split("\\n").find(l=>l.startsWith("// value "))
      return record?[{name:record.slice(9),origin:"Maker",factory:"getBuilder",
        type:"<T>(row:T, select:(value:T)=>void) => {readonly model:{readonly row:T}}"}]:[]
    }
  }`)
  const source=`// value make
    class Maker(val id:String)`
  put("src/Maker.kt",source)
  put("src/Bridge.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
    private val builder:dynamic=js("(function(row, select) { select(row); return {model:{row:row}} })")
    @JsExport fun getBuilder():dynamic=builder`)
  await compileProject(root)
  const producer=await import(pathToFileURL(path("dist/producer.mjs")))
  assert.equal(producer.make,producer.getBuilder())
  assert.equal(new producer.Maker("ok").id,"ok")
  const file=JSON.parse(read(path(".kjs/current/kt-modules.json")))["src/Maker.kt"]
  const single=await import(pathToFileURL(path("dist/"+file)))
  assert.equal(single.make,producer.make)
  put("consumer/node_modules/producer/package.json",{name:"producer",type:"module",exports:{".":"./producer.mjs"}})
  cpSync(path("dist"),path("consumer/node_modules/producer"),{recursive:true})
  put("consumer/main.mts",`import {make} from "producer"
    const result=make({id:1},row=>{
      row.id.toFixed()
      // @ts-expect-error payload is inferred
      row.missing
    })
    result.model.row.id.toFixed()
    // @ts-expect-error no field on the returned row
    result.model.row.other
    // @ts-expect-error readonly result
    result.model.row={id:2}
    // @ts-expect-error incompatible callback
    make("a",(n:number)=>{})
  `)
  const ts=(await import("typescript")).default
  const program=ts.createProgram([path("consumer/main.mts")],{module:ts.ModuleKind.NodeNext,target:ts.ScriptTarget.ESNext,
    strict:true,noEmit:true,types:[]})
  assert.deepEqual(ts.getPreEmitDiagnostics(program).map(d=>ts.flattenDiagnosticMessageText(d.messageText," ")),[])
  put("src/Maker.kt",source.replace("value make","value Maker"))
  await assert.rejects(compileProject(root),/Conflicting public JS export/)
  assert.match(read(path("dist/"+file.replace(/\.mjs$/,".d.mts"))),/const make: <T>/)
  put("src/Maker.kt",source.replace("value make","value create"))
  await compileProject(root)
  const types=()=>read(path("dist/"+file.replace(/\.mjs$/,".d.mts")))
  assert.match(types(),/const create: <T>/)
  assert.doesNotMatch(types(),/const make:/)
  put("src/Maker.kt","class Maker(val id:String)")
  await compileProject(root)
  assert.doesNotMatch(types(),/const (?:make|create):/)
})

test("FIR-only scopes erase a typed receiver and a chained result to shared non-Vue runtime classes",async t=>{
  const {root,put,path}=fixture(t)
  put("package.json",{name:"plain",type:"module",dependencies:{badges:"1.0.0","sample-controls":"1.0.0"}})
  put("kotlin.json",{name:"plain",platform:["kotlin","es"],output:{type:"library",dir:"dist"}})
  const program=npmDslFixture(put)
  put("src/Demo.kt",program)
  const api=projectApi(projectAt(root))
  assert.equal(api.bindingSources.length,2)
  assert.doesNotMatch(api.bindingSources.join(" "),/BadgeNode|BadgeScope/)
  const model=projectApi(projectAt(root),undefined,{idea:true})
  const entry="node_modules/sample-controls/index.d.ts"
  const source=read(path(entry))
  put(entry,source+"\nexport declare const BadgeNode: number")
  assert.throws(()=>projectApi(projectAt(root)),/Duplicate DSL export npm.sample-controls.BadgeNode/)
  put(entry,source)
  assert.equal(model.bindings[0].bindings[0][3][1],"npm.sample-controls.BadgeNode")
  assert.equal(model.bindings[0].source.file,path("node_modules/sample-controls/index.d.ts"))
  await compileProject(root)
  const badge=await import(pathToFileURL(path("dist/plain.mjs")))
  assert.equal(badge.runBadge(),"@Ada")
  assert.equal(badge.models(),"@Ada@Kol@Kol@Ada")
  assert.equal(badge.badgeCells(),"$Ada$k")
  put("src/Demo.kt",program+`
    private fun wrongRows() {
        val selected=forward(rows(row=Person("Ada"),detail={it.name}))
        selected.observe { it.other }
        selected.attach(RowsView.ref<String>())
        RowsView.bounded<Person>()
        RowsView.ref<Person?>()
        val ref=RowsView.ref<Person>()
        ref.value="wrong"
        ref.original=Person("no")
        ref.original.name
        rows("ok",detail={it}).observe { it.name }
    }`)
  await assert.rejects(compileProject(root),e=>{
    assert.match(e.message,/unresolved reference 'other'/i)
    assert.match(e.message,/argument type mismatch.*Ref/i)
    assert.match(e.message,/bound/i)
    assert.match(e.message,/Person\?/)
    assert.match(e.message,/assignment type mismatch/i)
    assert.match(e.message,/cannot be reassigned/i)
    assert.match(e.message,/unresolved reference 'name'/i)
    return true
  })
  put("src/Demo.kt",program+`
    private fun invalidCells(flag:Boolean) {
        rows("x")
        rows("x") { if(flag) slots.cell { it } }
        rows("x") { rows("nested") { slots.cell { it } } }
        rows("x",detail={it}) { slots.cell { it } }
        rows("x") { slots.cell { it }; slots.cell { it } }
        rows("x",fallback="x") { slots.cell { it }; println("duplicate") }
        rows(Person("Ada")) { slots.cell { it.missing } }
    }`)
  await assert.rejects(compileProject(root),e=>{
    assert.equal(e.message.match(/missing required input 'detail'/gi)?.length,3,e.message)
    assert.equal(e.message.match(/duplicate content for 'detail'/gi)?.length,2,e.message)
    assert.match(e.message,/duplicate content for 'fallback'/i)
    assert.match(e.message,/unresolved reference 'missing'/i)
    return true
  })
  put("src/Demo.kt",program+`
    private fun failures(s:Shelf, frozen:String) {
        var v="a"
        badge<String>() { item }
        badge(model=v,item=v) { item }
        badge(model=v,bindItem=v) { item }
        badge(model=v,onItem={}) { item }
        badge(model=frozen) { item }
        badge(model=s.title) { item }
        badge(item=v,bindCaption=v) { item }
    }`)
  await assert.rejects(compileProject(root),e=>{
    assert.match(e.message,/missing required input 'item'/i)
    assert.equal(e.message.match(/conflicting binding/gi)?.length,3,e.message)
    assert.match(e.message,/writable property for 'model'/)
    assert.match(e.message,/inaccessible setter for 'model'/i)
    assert.match(e.message,/cannot write .*bindCaption/i)
    return true
  })
  assert.equal(badge.states(),"@dark|@undefined|@null|@absent|@light|@false|@0|@")
  assert.equal(existsSync(path(".kjs/current/bindings/Plugin_2.kt")),false)
  put("src/Demo.kt",program.replace('present("dark")','present("invalid")'))
  await assert.rejects(compileProject(root),/TS2345.*tone/)
  put("src/Demo.kt",program.replace('tone=present(null)','level=present(null)'))
  await assert.rejects(compileProject(root),/TS2345.*level/)
  put("src/Demo.kt",program.replace("item.name","item.missing"))
  await assert.rejects(compileProject(root),/missing/)
  for(const side of ["left","right"])put("src/"+side+"/Rows.js","export default {prefix:'$'}")
  const pair=`import \`left/Rows.js\`.RowsView as Left
import \`right/Rows.js\`.RowsView as Right
import \`left/Rows.js\`.default as table
private fun pair(ref:Left.Ref<String>)=table(row="a",detail={it}).attach(ref).done()
fun isolated()=pair(Left.ref<String>())
private fun right(ref:Right.Ref<String>)=ref`
  put("src/Demo.kt",pair)
  await compileProject(root)
  put("src/Demo.kt",pair.replace("pair(Left.ref", "pair(Right.ref"))
  await assert.rejects(compileProject(root),/argument type mismatch.*Ref/i)
})

test("real SFC and KVUE retain identity, context, event payload, omitted arguments and evaluation order",async t=>{
  const {root,path,put}=fixture(t)
  put("src/components/Other.vue",card.replace("拾页文库","副本"))
  put("src/App.kt",source.replace("import local.catalog.findBook",`import local.catalog.findBook
import \`components/Other.vue\`.default as Other
import com.IceCreamQAQ.KVUE.vdom.buildVNodes`)+`
private var log = ""
private fun choose(second: Boolean) = (if (second) Other else BookCard).also { log += "R" }
private fun disabled(): Boolean { log += "D"; return false }
private fun nextBook() = findBook(1.0).also { log += "B" }
@JsExport fun trace(): String = log
@JsExport fun component() = getCard()
@JsExport fun nodes(second: Boolean): dynamic {
    log = ""
    return RenderFun {
        choose(second)(disabled = disabled(), book = nextBook(), onSelect = { log += it.title })
        val ref = identity(BookCard)
        ref(book = findBook(2.0))
        Holder(ref).value(book = findBook(3.0))
        val maybe = if (second) Other else null
        maybe?.invoke(book = findBook(3.0))
    }.buildVNodes()
}
`)
  put("entry.js",`export { component, nodes, trace, bookshelf } from "./src/App.kt"
export { default as Card } from "./src/components/BookCard.vue"
export { default as Other } from "./src/components/Other.vue"`)
  await build({root,configFile:false,plugins:[kotlinJs(),vue()],logLevel:"error",build:{
    lib:{entry:path("entry.js"),formats:["es"],fileName:()=>"test.mjs"},
    rolldownOptions:{external:["vue"]},minify:false
  }})
  const app=await import(pathToFileURL(path("dist/test.mjs")))
  assert.equal(app.component(),app.Card)
  for (const second of [true,false]) {
    const nodes=app.nodes(second)
    assert.equal(nodes.length,second?4:3)
    assert.equal(app.trace(),"RDB")
    assert.equal(nodes[0].type,second?app.Other:app.Card)
    assert.equal(nodes[1].type,app.Card)
    assert.equal(nodes[2].type,app.Card)
    assert.equal(nodes[0].props.disabled,false)
    assert.deepEqual(Object.keys(nodes[1].props),["book"])
    nodes[0].props.onSelect(nodes[1].props.book)
    assert.equal(app.trace(),"RDB林间图鉴")
  }
  const html=await renderToString(createSSRApp(app.bookshelf()))
  assert.match(html,/海风来信/)
  assert.match(html,/林间图鉴/)
  assert.match(html,/月球慢车/)
  const [library]=projectionLibraries([path(".kjs/current/cards.klib")])
  assert.equal(library.types.filter(t=>t.tree[3]?.[0]==="invoke").length,1)
  assert.ok(!JSON.stringify(library.types).includes(root))
  assert.doesNotMatch(read(path("dist/test.mjs")),/virtual:kjs-api|IrLinkageError/)
  const dts = read(path(".kjs/current/kotlin_cards/cards/App.export.d.mts"))
  assert.match(dts,/component\(\): unknown/)
  assert.doesNotMatch(dts,/kvue:render|invoke\(|jsinfer/)
})

test("K2 rejects invalid invocation, incompatible unions, widening and missing render context",async t=>{
  const {root,put}=fixture(t)
  put("src/components/Other.vue",card.replace("book: Book, disabled?: boolean","rank: number"))
  put("src/App.kt",source.replace("import local.catalog.findBook",
    "import local.catalog.findBook\nimport `components/Other.vue`.default as Other").replace("main(className",`
        card()
        card(book = "wrong")
        holder.value(book = findBook(1.0), disabled = "wrong")
        getCard()(book = findBook(1.0), onSelect = { it.email })
        card(book = findBook(1.0), missing = true)
        val wide: Any = card
        wide(book = findBook(1.0))
        val mixed = if (selected.isEmpty()) card else Other
        mixed(book = findBook(1.0))
        main(className`)+`
fun noScope() = BookCard(book = findBook(1.0))
fun <T> noBound(c: T) = c(book = findBook(1.0))
`)
  await assert.rejects(compileProject(root),error=>{
    const text=error.message
    assert.doesNotMatch(text,/Exception|internal compiler error/i)
    for (const pattern of [/no value passed.*book/i,/book = "wrong"/,/Boolean/,/unresolved reference 'email'/i,
      /missing = true/,/wide\(book/,/mixed\(book/,/noScope/,/noBound/]) assert.match(text,pattern)
    return true
  })
})

test("Vite dev preserves Kotlin output for template edits, rolls back a props error and reuses FIR",async t=>{
  const {root,put,path}=fixture(t)
  // The inherited slot method omits its default fallback. A warm link
  // has to recover that default through the component's fake override.
  const slots=source.replace("val card = BookCard",'slot("item", mapOf("label" to selected))\n        val card = BookCard')
  put("src/App.kt",slots)
  const session=developmentSession(root)
  try {
    const first=await session.build()
    const stamp=path(".kjs/dev/key"),original=read(stamp)
    assert.ok(first.graph)
    put("src/components/BookCard.vue",card.replace("拾页文库","藏书室"))
    assert.equal((await session.build()).changed,false)
    put("src/components/BookCard.vue",card.replace("disabled?: boolean","disabled?: string"))
    await assert.rejects(session.build(),/String/)
    assert.equal(read(stamp),original)
    put("src/components/BookCard.vue",card)
    await session.build()
    put("src/App.kt",slots.replace("selected = book.title","selected = book.author"))
    const edit=await session.build()
    assert.equal(edit.stats.fir,"resident")
    assert.equal(edit.stats.backend,"resident")
    assert.ok(existsSync(edit.js))
  } finally {await session.close()}
})

test("a KLIB restores invoke through a function return with no producer sources, and requires its provider",async t=>{
  const producer=fixture(t), consumer=fixture(t)
  const pkg=JSON.parse(read(join(demo,"package.json")))
  producer.put("package.json",{...pkg,name:"@sample/cards"})
  producer.put("kotlin.json",{...config,name:"widgets",output:{type:"klib"},ksp:[],compilerPlugins:["kjs"]})
  producer.put("src/Library.kt","package widgets\nimport `components/BookCard.vue`.default as BookCard\nfun card() = BookCard\n")
  const result=await compileProject(producer.root)
  const dep="node_modules/@sample/cards/"
  const lib=consumer.path(dep)
  consumer.put(dep+"package.json",{name:"@sample/cards",version:"0.0.1",type:"module",
    exports:{"./components/BookCard.vue":"./card.mjs"},kjs:{format:1,libraries:["./widgets.klib"]}})
  cpSync(result.klib,join(lib,"widgets.klib"))
  await build({root:producer.root,configFile:false,plugins:[vue()],logLevel:"error",
    build:{outDir:lib,emptyOutDir:false,lib:{entry:producer.path("src/components/BookCard.vue"),formats:["es"],fileName:()=>"card.mjs"},
      rolldownOptions:{external:["vue"]}}})
  rmSync(producer.root,{recursive:true,force:true})
  rmSync(consumer.path("src/components"),{recursive:true,force:true})
  consumer.put("package.json",{...pkg,dependencies:{...pkg.dependencies,"@sample/cards":"0.0.1"}})
  consumer.put("kotlin.json",{...config,ksp:[],compilerPlugins:["kjs"]})
  consumer.put("src/Main.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package client
import com.IceCreamQAQ.KVUE.vdom.*
import local.catalog.findBook
import widgets.card
private fun <T> pass(value:T):T = value
@JsExport fun create():dynamic = RenderFun {
    val component = pass(card())
    component(book = findBook(2.0), onSelect = { println(it.title) })
}.buildVNodes()[0]`)
  consumer.put("entry.js",'export { create } from "./src/Main.kt"')
  await build({root:consumer.root,configFile:false,plugins:[kotlinJs()],logLevel:"error",build:{
    lib:{entry:consumer.path("entry.js"),formats:["es"],fileName:()=>"client.mjs"},
    rolldownOptions:{external:["vue"]}}})
  const app=await import(pathToFileURL(consumer.path("dist/client.mjs")))
  assert.match(await renderToString(app.create()),/林间图鉴/)
  consumer.put("kotlin.json",{...config,ksp:[],compilerPlugins:["kjs"],plugins:[]})
  await assert.rejects(compileProject(consumer.root),/missing kjs plugin for kvue:render/i)
})

test("generic SFC, model update, slot content and exposed instance stay typed through an alias",async t=>{
  const {root,put,path}=fixture(t)
  put("tsconfig.json",{compilerOptions:{paths:{"@cards/*":["./src/components/*"]},strict:true}})
  put("src/components/Reader.vue",`<script setup lang="ts" generic="T extends { readonly id:number }">
defineProps<{book:T; field?:keyof T & string}>()
defineEmits<{select:[item:T]}>()
defineSlots<{default(scope:{caption:string; row:T; meta:{current:T; index:number}; other?:T}):unknown}>()
defineModel<string>({required:true})
defineExpose({name:"reader"})
</script>
<template><slot caption="open" :row="book" :meta="{current:book,index:1}"/></template>`)
  const app=`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package cards
import \`@cards/Reader.vue\`.default as Reader
import com.IceCreamQAQ.KVUE.vdom.RenderFun
import com.IceCreamQAQ.KVUE.vdom.buildVNodes
import com.IceCreamQAQ.KVUE.kvui.span
import local.catalog.findBook
private var result=""
private fun <T> pass(value:T)=value
@JsExport fun log():String=result
@JsExport fun card():dynamic=RenderFun {
    pass(Reader)(book=findBook(1.0),field="title",modelValue="before",
        onSelect={result+=it.title},
        onUpdateModelValue={result+=it.uppercase()},
        onExpose={result+=it?.name ?: "gone"},
        slotDefault={ scope -> RenderFun {
            span("slot-"+scope.caption+"-"+scope.row.title+"-"+scope.meta.current.title+"-"+scope.meta.index)
        } })
}.buildVNodes()[0]
data class Author(val penName: String, val id: Int = 2)
@JsExport fun other():dynamic=RenderFun {
    val alias=pass(Reader)
    alias(book=Author("Ada"),field="penName",modelValue="ready",
        slotDefault={ s -> RenderFun { span(s.row.penName + (s.other?.penName ?: "!")) } })
}.buildVNodes()[0]`
  put("src/App.kt",app)
  const model=projectApi(projectAt(root),undefined,{idea:true})
  assert.equal(model.bindings[0].source.file,path("src/components/Reader.vue"))
  put("entry.js",'export {card,log,other} from "./src/App.kt"')
  await build({root,configFile:false,resolve:{alias:{"@cards":path("src/components")}},plugins:[kotlinJs(),vue()],logLevel:"error",
    build:{lib:{entry:path("entry.js"),formats:["es"],fileName:()=>"reader.mjs"},
      rolldownOptions:{external:["vue"]},minify:false}})
  const m=await import(pathToFileURL(path("dist/reader.mjs")))
  const node=m.card()
  assert.equal(node.props.modelValue,"before")
  node.props.onSelect({title:"selected"})
  node.props["onUpdate:modelValue"]("ok")
  node.props.ref({name:"reader"})
  node.props.ref(null)
  assert.equal(m.log(),"selectedOKreadergone")
  assert.match(await renderToString(createSSRApp({render:()=>node})),/slot-open-.*-.*-1/)
  assert.match(await renderToString(createSSRApp({render:()=>m.other()})),/Ada!/)
  put("src/App.kt",app.replace('field="title"','field="penName"').replace("val id: Int = 2","val rank: Int = 2"))
  await assert.rejects(compileProject(root),e=>/TS2322.*penName/.test(e.message) && /TS2344.*id/.test(e.message))
  put("src/App.kt",app.replace("it.title","it.email").replace("scope.caption","scope.bad").replace("it?.name","it?.unknown")
    .replace("scope.meta.current.title","scope.meta.current.penName").replace("s.row.penName","s.row.title"))
  await assert.rejects(compileProject(root),e=>/email/.test(e.message) && /unknown/.test(e.message) && /bad/.test(e.message) && /'penName'/.test(e.message) && /'title'/.test(e.message))
})

test("a native list infers record fields for constrained slot and event arguments",async t=>{
  const {root,put,path}=fixture(t)
  const previous=process.env.KJS_INFERENCE_TRACE
  process.env.KJS_INFERENCE_TRACE=path("grid.tsv")
  t.after(()=>{if(previous===undefined) delete process.env.KJS_INFERENCE_TRACE;else process.env.KJS_INFERENCE_TRACE=previous})
  const sample=join(import.meta.dirname,"fixtures/generic-slot")
  put("src/components/Grid.vue",read(join(sample,"Grid.vue")))
  const src=read(join(sample,"GridUse.kt"))
  put("src/App.kt",src)
  await compileProject(root)
  put("src/App.kt",src.replace('rowKey="isbn"','rowKey="title"')
    .replace("it.isbn","it.unknownEvent").replace("cell.item.isbn","cell.item.price"))
  await assert.rejects(compileProject(root),e=>/TS2322.*title/.test(e.message) &&
    /unknownEvent/.test(e.message) && /'price'/.test(e.message))
  const routes=read(path("grid.tsv")).trim().split("\n").map(line=>line.split("\t"))
    .filter(parts=>parts[2]==="jsObject").map(parts=>parts[1])
  assert.ok(routes.includes("local"))
  assert.ok(!routes.includes("plan"),"factory signature must be available before nested FIR inference")
})

test("compatible binding plugins offer separate K2 overloads with independent lowerings",async t=>{
  const {root,put,path}=fixture(t)
  put("package.json",{name:"overload",type:"module",dependencies:{badges:"1.0.0"}})
  put("kotlin.json",{platform:["kotlin","es"],output:{dir:"dist"}})
  put("node_modules/badges/package.json",{name:"badges",version:"1.0.0",kjs:{format:1,plugins:["./a.mjs","./b.mjs"]}})
  for (const [name,kind] of [["a","string"],["b","number"]]) put("node_modules/badges/"+name+".mjs",`
    import {join} from "node:path"
    export default {name:"${name}",
      ${name==="a"?'resolveId({roots}){return join(roots[0],"badge.js")},load(){return {exports:{default:{}}}},':""}
      generate(){return {overloads:[{operation:"show",parameters:[{name:"value",type:["${kind}",""]}]}]}},
      kotlin:'package badge\\nimport dev.kjs.jsinfer\\ninternal fun ${name}(c:jsinfer,p:dynamic):String="${name}"+p.value',
      lowerings:{show:{adapter:"badge.${name}",result:"kotlin.String"}}}`)
  put("src/badge.js","export default {}")
  put("src/App.kt",`@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import \`badge.js\`.default as badge
fun forwarded()=badge
@JsExport fun run()=forwarded()("x")+forwarded()(2.0)`)
  const build=await compileProject(root)
  assert.equal((await import(pathToFileURL(path("dist/app.mjs")))).run(),"axb2")
  const [index]=projectionLibraries([build.klib])
  assert.equal(index.types[0].tree.filter(n=>n[0]==="invoke").length,2)
})

test("an IDEA and CLI source can be backed by a Vite plugin virtual module",async t=>{
  const {root,path,put}=fixture(t)
  put("package.json",{name:"virtual",type:"module",dependencies:{labels:"1.0.0"}})
  put("kotlin.json",{platform:"browser"})
  put("src/source.label","declaration")
  put("node_modules/labels/package.json",{name:"labels",version:"1.0.0",kjs:{format:1,plugins:["./plugin.mjs"]}})
  put("node_modules/labels/plugin.mjs",`import {join} from "node:path"
    export default {name:"labels",
      resolveId({specifier,roots}) {
        if (specifier==="source.label") return {file:join(roots[0],specifier),runtime:"virtual:labels/source"}
      },
      load(){return {exports:{title:{valueType:["record","",["val","text",["string",""]]]}}}}
    }`)
  put("src/Label.kt","@file:OptIn(kotlin.js.ExperimentalJsExport::class)\nimport `source.label`.title\n@JsExport fun label():String=title.text")
  const seen=[false,true].map(idea=>projectApi(projectAt(root),undefined,{idea}).bindings[0])
  assert.equal(seen[0].source.file,path("src/source.label"))
  assert.equal(seen[0].view,seen[1].view)
  assert.equal(seen[0].runtime,"virtual:labels/source")
  put("main.js",'export {label} from "virtual:kotlin"')
  const labels={name:"labels",
    resolveId(id){if(id==="virtual:labels/source") return "\0"+id},
    load(id){if(id==="\0virtual:labels/source") return 'export const title={text:"ok"}'}}
  await build({root,configFile:false,plugins:[kotlinJs(),labels],logLevel:"error",build:{
    lib:{entry:path("main.js"),formats:["es"],fileName:()=>"virtual.mjs"}}})
  assert.equal((await import(pathToFileURL(path("dist/virtual.mjs")))).label(),"ok")
})

test("Int arguments specialize only scalar TS number parameters, preserving Kotlin calls and single evaluation",async t=>{
  const {root,path,put}=fixture(t)
  put("src/components/Counter.vue",`<script setup lang="ts">
defineProps<{ total:number; other?:number; data?:number[]; maybe?:number|null; mode?:1|2; size?:"sm"|"lg" }>()
</script><template><div>{{total}}</div></template>`)
  put("src/math.ts",`export function twice(n:number):number { return n*2 }
export function digit(n:1|2):number {return n}`)
  const code=`import \`components/Counter.vue\`.default as Counter
import com.IceCreamQAQ.KVUE.vdom.RenderFun
import com.IceCreamQAQ.KVUE.vdom.buildVNodes
import local.math.twice
import local.math.digit
private fun <T> pass(item:T):T=item
private class Book(val count:Int)
private fun pick(n:Int)="int"
private fun pick(n:Double)="double"
private fun only(n:Double)=n
private var calls=0
private fun step()=++calls
fun nodes():dynamic {
    calls=0
    val n=3
    val book = Book(9)
    val maybe: Int?=book.count
    check(n / 2 == 1 && pick(n)=="int" && pick(2.0)=="double")
    check(twice(step())==2.0 && twice(pass(n))==6.0 && digit(1)==1.0)
    val view=RenderFun {
        Counter(total=1, other=n, mode=2, size="sm")
        Counter(total=n, other=book.count)
        Counter(total=pass(n), other=step())
        Counter(total=book.count, other=1.5, maybe=maybe)
    }.buildVNodes()
    check(calls == 2)
    return view
}`
  put("src/Main.kt",code)
  put("entry.js",'export {nodes} from "./src/Main.kt"')
  await build({root,configFile:false,plugins:[kotlinJs(),vue()],logLevel:"error",build:{
    lib:{entry:path("entry.js"),formats:["es"],fileName:()=>"test.mjs"},
    rolldownOptions:{external:["vue"]},minify:false
  }})
  const app=await import(pathToFileURL(path("dist/test.mjs")))
  assert.deepEqual(app.nodes().map(v=>[v.props.total,v.props.other,v.props.maybe]),
    [[1,3,undefined],[3,9,undefined],[3,2,undefined],[9,1.5,9]])
  const bad=[
    'only(n)','Counter(total=maybe)','Counter(total="1")','Counter(total=1L)',
    'Counter(total=n, data=items)','digit(3)','twice("2")','twice(1L)',
    'Counter(total=n,mode=3)','Counter(total=n,size="xl")'
  ]
  put("src/Main.kt",code+'\nfun bad(n:Int,maybe:Int?,items:Array<Int>)=RenderFun {\n'+bad.join("\n")+'\n}')
  await assert.rejects(compileProject(root),e=>{
    for(const [i,s] of bad.entries()) assert.ok(e.message.includes("Main.kt:"+(code.split("\n").length+i+2)+":"),s+"\n"+e.message)
    return true
  })
})

test("claimed npm exports keep their TS origin, ordinary siblings and runtime identity",async t=>{
  const {root,path,put}=fixture(t)
  const settings={name:"plain",platform:"browser"}
  put("package.json",{name:"plain",type:"module",dependencies:{widgets:"1",format:"1",legacy:"1"}})
  put("kotlin.json",settings)
  const {source,plugins,manifest,declaration}=npmBindingFixture(put)
  put("src/Demo.kt",source)
  const api=idea=>projectApi(projectAt(root),undefined,{idea})
  const data=api(true)
  const lookup=(pkg,name)=>data.symbols.find(s=>s.module===pkg && s.export===name)
  const label=lookup("npm.widgets","label")
  const other=lookup("npm.widgets.alias","Other")
  const legacy=lookup("npm.legacy","label")
  assert.equal(data.bindings.length,4)
  assert.equal(lookup("npm.widgets","up").value.kind,"function")
  assert.equal(label.id,other.id)
  assert.equal(label.view,lookup("npm.widgets.alias","default").view)
  assert.equal(label.view,other.view)
  assert.notEqual(label.declarationId,legacy.declarationId)
  assert.notEqual(label.view,legacy.view)
  assert.equal(other.runtime,"widgets/alias")
  assert.equal(other.source.file,path("node_modules/widgets/index.d.ts"))
  assert.equal(label.bindings.length,3)
  assert.ok(data.navigation.get(other.alias).some(n=>n.name==="Other"))
  put("node_modules/widgets/index.d.ts",declaration.replace("prefix: string","prefix: number"))
  assert.notEqual(api(false).bindings.find(s=>s.export==="Other").view,label.view)
  put("node_modules/widgets/index.d.ts",declaration)
  put("kotlin.json",{...settings,plugins:[]})
  assert.equal(api(false).symbols.find(s=>s.export==="Other").value.kind,"object")
  put("kotlin.json",settings)
  put("entry.js",'export { original, run } from "./src/Demo.kt"\nexport { label } from "widgets"')
  await build({root,configFile:false,plugins:[kotlinJs()],logLevel:"error",build:{
    lib:{entry:path("entry.js"),formats:["es"],fileName:()=>"test.mjs"},minify:false
  }})
  const app=await import(pathToFileURL(path("dist/test.mjs")))
  assert.equal(app.original(),app.label)
  assert.equal(app.run(),"@@ADA@!@old")
  const session=developmentSession(root)
  try {
    await session.build()
    put("src/Demo.kt",source.replace('"Ada"','"Pat"'))
    const edit=await session.build()
    assert.equal(edit.stats.backend,"resident")
    const bad = source.replace('"value" to "K"', '"value" to false')
    put("src/Demo.kt",bad)
    await assert.rejects(session.build(),/TS2345.*entries/)
    put("src/Demo.kt",source.replace(', "label" to "Key"', ''))
    await assert.rejects(session.build(),/TS2345.*entries/)
    put("src/Demo.kt",source)
    put("node_modules/widgets/index.d.ts",declaration.replace("prefix: string","prefix: boolean"))
    await assert.rejects(session.build({recheck:true}),/plus|Boolean|unresolved reference/i)
    put("node_modules/widgets/index.d.ts",declaration)
    await session.build({recheck:true})
  } finally { await session.close() }
  put("node_modules/format/duplicate.mjs",'export default {name:"duplicate",loadExport(){return {}}}')
  plugins.push("./duplicate.mjs")
  manifest()
  assert.throws(()=>api(false),/Multiple kjs export providers.*format, duplicate/)
})
