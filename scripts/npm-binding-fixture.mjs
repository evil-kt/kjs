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
  put("node_modules/sample-controls/index.d.ts","export declare const Badge: {readonly prefix:string}")
  put("node_modules/sample-controls/index.js",'export const Badge={prefix:"@"}')
  put("node_modules/badges/index.mjs",`export default {
      name:"badges",
      loadExport(record) { if(record.runtime==="sample-controls" && record.export==="Badge") return {valueType:["record",""]} },
      generate(symbol) { if(symbol.runtime!=="sample-controls") return; return {invoke:{operation:"render",generics:[{name:"T"}],parameters:[
        {name:"item",type:["param","T"]},{name:"after",optional:true,type:["function","",["void",""]]}]}} },
      lowerings:{render:{adapter:"badge.make",result:"badge.Box"}},
      projectDsl(value,{packageName,kotlin}) {
        return {result:"BadgeNode",adapter:"badge.make",scopes:[
          {name:"BadgeNode",base:"badge.Box",exported:true,members:[
            {name:"done",parameters:[],returns:["string",""],adapter:"badge.finish"}]},
          {name:"BadgeScope",base:"badge.Base",parameters:["T"],members:[
            {name:"item",returns:["param","T"],adapter:"badge.item"}]}],
          trailing:{name:"block",type:kotlin("badge.Block",kotlin(packageName+".BadgeScope",["param","T"]))}}
      },
      kotlin:[
        "package badge",
        "open class Box(val value:String)",
        "open class Base(val payload:Any?)",
        "fun interface Block<S:Base> { fun S.draw():String }",
        "internal fun item(scope:Base):dynamic=scope.payload",
        "internal fun finish(node:Box):String=node.value",
        "internal fun make(badge:dev.kjs.jsinfer,props:dynamic):Box {",
        "  val fn=props.block.unsafeCast<Block<Base>>()",
        "  return Box(badge.asDynamic().prefix + with(fn) { Base(props.item).draw() })",
        "}"
      ].join("\\n")
    }`)
  return `@file:OptIn(kotlin.js.ExperimentalJsExport::class)
    import npm.\`sample-controls\`.Badge as badge
    class Person(val name:String)
    private fun <T> forward(x:T)=x
    @JsExport fun runBadge():String = forward(badge)(item=Person("Ada")) { item.name }.done()`
}
