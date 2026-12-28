// Shared by the Vite fixture and the headless stock IDEA project.
export function npmBindingFixture(put) {
  const plugins=["./plugin.mjs"]
  const manifest=()=>put("node_modules/format/package.json",{name:"format",version:"1.0.0",kjs:{format:1,plugins}})
  manifest()
  put("node_modules/format/plugin.mjs",`export default {
    name:"format",
    loadExport(record,ctx) {
      if (record.runtime==="sample-controls") return
      if (record.export==="unused") throw Error("eager export")
      if (!ctx.type.getProperty("prefix")) return
      if (ctx.symbol.name!=="label" || ctx.exported.name!==record.export) throw Error("lost declaration")
      return {metadata:{formatter:true}}
    },
    generate(symbol) {
      if (!symbol.metadata?.formatter) return
      return {overloads:[
        {operation:"show",parameters:[{name:"text",type:["string",""]},{name:"total",optional:true,type:["number",""]},
          {name:"mode",optional:true,type:["union","",["text","compact"],["text","full"]]}]},
        {operation:"show",generics:[{name:"T"}],parameters:[{name:"item",type:["param","T"]},
          {name:"items",type:["readonlyArray","",["param","T"]],optional:true},
          {name:"format",type:["function","",["param","T"],["string",""]]}]},
        {operation:"show",generics:[{name:"T"}],parameters:[
          {name:"entries",type:["readonlyArray","",["record","",["val","value",["param","T"]],["val","label",["string",""]]]]},
          {name:"item",type:["param","T"]},
          {name:"format",type:["function","",["param","T"],["string",""]]}]}
      ]}
    },
    lowerings:{show:{adapter:"format.show",result:"kotlin.String"}},
    kotlin:"package format\\ninternal fun show(value: dev.kjs.jsinfer, props: dynamic): String = value.asDynamic().prefix + (props.text ?: props.format(props.item))"
  }`)
  const declaration='export declare const label: { readonly prefix: string }\nexport declare const unused: number\nexport declare function up(x:string):string'
  const exports={".":{types:"./index.d.ts",default:"./index.js"},"./alias":{types:"./alias.d.ts",default:"./alias.js"}}
  const library=(dir,version)=>{
    put(dir+"/package.json",{name:"widgets",type:"module",version,exports})
    put(dir+"/index.d.ts",declaration)
    put(dir+"/index.js",'export const label={prefix:"@"}, unused=1; export const up=x=>x.toUpperCase()')
    for(const ext of ["d.ts","js"]) put(dir+"/alias."+ext,'export {label as default,label as Other} from "./index.js"')
  }
  library("node_modules/widgets","1.0.0")
  library("node_modules/legacy/node_modules/widgets","0.9.0")
  put("node_modules/legacy/package.json",{name:"legacy",type:"module",version:"1.0.0",exports:{".":exports["."]}})
  for(const ext of ["d.ts","js"]) put("node_modules/legacy/index."+ext,'export {label} from "widgets"')
  const source=`import npm.widgets.label as Label
import npm.widgets.up
import npm.widgets.alias.default as Default
import npm.widgets.alias.Other
import npm.legacy.label as Legacy
private fun <T> pass(t:T)=t
private class Book(val name:String)
fun original():dynamic = pass(Default)
fun run():String {
    val alias = pass(Label)
    val entries = arrayOf(dev.kjs.jsObject("value" to "K", "label" to "Key"))
    check(alias(entries=entries, item="K", format={ it.lowercase() })=="@k")
    check(alias(items=arrayListOf("K"), item="K", format={ it.lowercase() })=="@k")
    return alias.prefix + alias(item=Book("Ada"), format={ up(it.name) }) +
        Other(text="!", total=pass(2)) + Legacy(text="old")
}`
  return {source,plugins,manifest,declaration}
}

// No Vue dependency. Share the same npm declaration, JS identity and virtual
// member signatures between the CLI test and the standalone IDE fixture.
export function npmDslFixture(put) {
  put("node_modules/badges/package.json",{name:"badges",version:"1.0.0",kjs:{format:1,plugins:["./index.mjs"]}})
  put("node_modules/sample-controls/package.json",{name:"sample-controls",version:"1.0.0",type:"module",main:"index.js",types:"index.d.ts"})
  put("node_modules/sample-controls/index.d.ts","export declare const Badge: {readonly prefix:string}\nexport declare const Rows: {readonly prefix:string}")
  put("node_modules/sample-controls/index.js",'export const Badge={prefix:"@"}, Rows={prefix:"$"}')
  put("node_modules/badges/index.mjs",`export default {
      name:"badges",
      dslOwner(name,ctx){if(name==="RowsView") return ctx.exports.has("Rows")?"Rows":"default"},
      resolveId({specifier,roots}) { if (specifier.endsWith("/Rows.js")) return roots[0]+"/"+specifier },
      load(){ return {exports:{default:{valueType:["record",""],metadata:{rows:true}}}} },
      loadExport(record) { if(record.runtime==="sample-controls" && ["Badge","Rows"].includes(record.export)) return {valueType:["record",""]} },
      generate(symbol) { if(symbol.runtime!=="sample-controls"&&!symbol.metadata?.rows) return
        if (symbol.export==="Rows" || symbol.metadata?.rows) return {invoke:{operation:"render",generics:[{name:"T"}],parameters:[
          {name:"row",type:["param","T"]},{name:"detail",type:["function","",["param","T"],["string",""]]},
          {name:"fallback",optional:true,type:["string",""]}]}}
        return {invoke:{operation:"render",generics:[{name:"T"}],parameters:[
        {name:"item",type:["param","T"]},
        {name:"onItem",optional:true,type:["function","",["param","T"],["void",""]]},
        {name:"caption",optional:true,type:["string",""]},
        {name:"onCaption",optional:true,type:["function","",["nullable","",["string",""]],["void",""]]},
        {name:"labelText",optional:true,type:["string",""]},
        {name:"onText",optional:true,type:["function","",["nullable","",["string",""]],["void",""]]},
        {name:"level",optional:true,type:["union","",["numeric","0"],["numeric","1"]]},
        {name:"tone",optional:true,type:["union","",["text","light"],["text","dark"],["null",""]]},
        {name:"mixed",optional:true,type:["union","",["string",""],["number",""],["boolean",""]]},
        {name:"after",optional:true,type:["function","",["void",""]]}]}} },
      lowerings:{render:{adapter:"badge.make",result:"badge.Box"}},
      projectDsl(value,{packageName,kotlin}) {
        if(value.export==="Rows" || value.metadata?.rows)return {result:"Table",adapter:"badge.table",
          scopes:[
            {name:"RowsView",exported:true,object:true,base:"dev.kjs.jsinfer",members:[
              {name:"ref",generics:[{name:"R",bound:["record",""]}],parameters:[],returns:kotlin(value.module+".RowsView.Ref",["param","R"]),adapter:"badge.reference"},
              {name:"bounded",generics:[{name:"R",bound:["string",""]}],parameters:[],
                returns:kotlin(value.module+".RowsView.Ref",["param","R"]),adapter:"badge.reference"}]},
            {name:"Slots",nestedIn:"RowsView",base:"badge.Base",members:[]},
            {name:"cell",nestedIn:"RowsView.Slots",base:"badge.Base",parameters:["R"],members:[
              {name:"row",returns:["param","R"],adapter:"badge.item"}]},
            {name:"Ref",nestedIn:"RowsView",base:"badge.Base",parameters:["R"],members:[
              {name:"value",returns:["param","R"],adapter:"badge.item",setter:"badge.update"},
              {name:"original",returns:["unknown",""],adapter:"badge.item"}]},
            {name:"Table",base:"badge.Box",parameters:["T"],members:[
              {name:"done",parameters:[],returns:["string",""],adapter:"badge.finish"},
              {name:"observe",parameters:[{name:"fn",type:["function","",["param","T"],["void",""]]}],
                returns:kotlin(packageName+".Table",["param","T"]),adapter:"badge.observe"},
              {name:"attach",parameters:[{name:"ref",type:kotlin(value.module+".RowsView.Ref",["param","T"])}],
                returns:kotlin(packageName+".Table",["param","T"]),adapter:"badge.attach"}]},
            {name:"Cells",base:"badge.Base",parameters:["T"],members:[
              {name:"cell",parameters:[{name:"content",type:["function","",["param","T"],["string",""]]}],
               returns:["void",""],adapter:"badge.accept"}]},
            {name:"Content",base:"badge.Base",parameters:["T"],members:[
              {name:"slots",returns:kotlin(packageName+".Cells",["param","T"])}]}],
          trailing:{name:"body",optional:true,type:kotlin("badge.Content",kotlin(packageName+".Content",["param","T"]))},
          content:{members:[{parameter:"detail",scope:"Cells",method:"cell"}],body:"fallback"}}
        return {result:"BadgeNode",adapter:"badge.make",writer:"badge.write",writes:[
          {name:"bindItem",value:"item",change:"onItem"},{name:"model",value:"item",change:"onItem"},
          {name:"bindCaption",value:"caption",change:"onCaption"},
          {name:"bindText",value:"labelText",change:"onText",coerce:{target:"kotlin.String",writer:"badge.convert"}}],
          inputBox:{type:"badge.Option",factory:"badge.present",omitted:"badge.Option.Skip"},scopes:[
          {name:"BadgeNode",base:"badge.Box",exported:true,members:[
            {name:"done",parameters:[],returns:["string",""],adapter:"badge.finish"}]},
          {name:"BadgeScope",base:"badge.Base",parameters:["T"],members:[
            {name:"item",returns:["param","T"],adapter:"badge.item"}]}],
          trailing:{name:"block",type:kotlin("badge.Block",kotlin(packageName+".BadgeScope",["param","T"]))}}
      },
      kotlin:[
        "package badge",
        "sealed interface Option<out T> { object Skip:Option<Nothing>; class Value<T>(val item:T):Option<T> }",
        "fun <T> present(x:T):Option<T> = Option.Value(x)",
        "open class Box(val value:String,val row:Any?=null)",
        "internal fun observe(box:Box,fn:(Any?)->Unit):Box=box.also { fn(it.row) }",
        "internal fun reference(source:dev.kjs.jsinfer):Base=Base(source)",
        "internal fun attach(box:Box,ref:Base):Box=box",
        "internal fun update(base:Base,value:Any?) { base.payload=value }",
        "open class Base(var payload:Any?) { var cell:((Any)->String)?=null }",
        "fun interface Content<S:Base> { fun S.draw() }",
        "internal fun accept(scope:Base, fn:(Any)->String) { scope.cell=fn }",
        "internal fun table(value:dev.kjs.jsinfer,props:dynamic):Box {",
        "  val base=Base(props.row)",
        "  val f=props.body.unsafeCast<Content<Base>?>()",
        "  if(f!=null) with(f) { base.draw() }",
        "  val cb=base.cell ?: props.detail.unsafeCast<(Any)->String>()",
        "  return Box(value.asDynamic().prefix + cb(props.row),props.row)",
        "}",
        "fun interface Block<S:Base> { fun S.draw():String }",
        "internal fun item(scope:Base):dynamic=scope.payload",
        "internal fun finish(node:Box):String=node.value",
        "internal fun <T> write(props:dynamic, key:String, event:String, value:T) { props[key]=value }",
        "internal fun <T> convert(props:dynamic,key:String,event:String,value:T) { props[key]=value; props.converted=true }",
        "internal fun make(badge:dev.kjs.jsinfer,props:dynamic):Box {",
        "  val fn=props.block.unsafeCast<Block<Base>>()",
        "  if(props.labelText!=null) check(props.converted==true)",
        '  val state = if (!js("Object.hasOwn")(props,"tone").unsafeCast<Boolean>() && !js("Object.hasOwn")(props,"mixed").unsafeCast<Boolean>()) "" else {',
        '    val v:Any?=if(js("Object.hasOwn")(props,"mixed").unsafeCast<Boolean>()) props.mixed else props.tone',
        '    when { v === Option.Skip -> "absent"; jsTypeOf(v)=="undefined" -> "undefined"; v is Option.Value<*> -> v.item.toString(); else -> v.toString() }',
        "  }",
        "  return Box(badge.asDynamic().prefix + state + with(fn) { Base(props.item).draw() })",
        "}"
      ].join("\\n")
    }`)
  return `@file:OptIn(kotlin.js.ExperimentalJsExport::class)
    import npm.\`sample-controls\`.Badge as badge
    import npm.\`sample-controls\`.Rows as rows
    import npm.\`sample-controls\`.RowsView
    import badge.Option
    import badge.present
    class Person(val name:String)
    private fun <T> forward(x:T)=x
    @JsExport fun runBadge():String = forward(badge)(item=Person("Ada")) { item.name }.done()
    private fun showCell(cell:RowsView.Slots.cell<Person>):String=cell.row.name
    @JsExport fun badgeCells():String {
        val table=forward(rows)
        var trace=""
        val ref=RowsView.ref<Person>()
        ref.value=Person("Lin")
        check(ref.value.name=="Lin")
        val node=table(row=Person("Ada")) {
            slots.cell { person -> trace+="C"; person.name }
            trace+="B"
        }
        val chained=forward(node).attach(ref).observe { selected -> check(selected.name=="Ada") }
        check(node===chained)
        val a=chained.done()
        val b=table(row="K", detail={ it.lowercase() }).attach(RowsView.bounded<String>())
            .observe { check(it.lowercase()=="k") }.done()
        check(table(row="other",fallback="x") { slots.cell { it } }.done()=="$"+"other")
        check(trace=="BC")
        return a+b
    }
    private class Shelf {
        var title="Ada"
            private set
        var person=Person(title)
        fun inside()=badge(model=title) { item }.done()
    }
    @JsExport fun models():String {
        var calls=0
        val shelf=Shelf()
        fun next():Shelf { calls++; return shelf }
        var label by kotlin.properties.Delegates.notNull<String>()
        label="Kol"
        val a=forward(badge)(bindItem=next().person) { item.name }.done()
        val b=badge(model=label) { item }.done()
        val c=badge(item=label,bindText=label,onItem={ label=it }) { item }.done()
        check(calls==1)
        return a+b+c+shelf.inside()
    }
    @JsExport fun states():String {
        var calls=0
        fun next():String { calls++; return "light" }
        val stored=present("dark")
        val absent:Option<String> = Option.Skip
        val result=listOf(
            badge("x",tone=forward(stored)) { "" }.done(),
            badge("x",tone=kotlin.js.undefined) { "" }.done(),
            badge("x",tone=present(null)) { "" }.done(),
            badge("x",tone=absent) { "" }.done(),
            badge("x",tone=present(next())) { "" }.done(),
            badge("x",mixed=present(false)) { "" }.done(),
            badge("x",mixed=present(0)) { "" }.done(),
            badge("x",mixed=present("")) { "" }.done()
        )
        check(calls==1)
        return result.joinToString("|")
    }`
}
