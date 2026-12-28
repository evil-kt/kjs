// Exercise the signature checker with a plain TypeScript package and no framework.
export function structuralInputs(put) {
  put("node_modules/typed-cells/package.json",{name:"typed-cells",version:"1.0.0",types:"index.d.ts"})
  put("node_modules/typed-cells/index.d.ts",`
    export interface Box<T,S=T> { get value(): T; set value(v:S) }
    type Read<T> = T extends Box<infer R> ? R : T
    export function wrap<T>(input:T): [T] extends [Box<any>] ? T : Box<Read<T>,Read<T>|T>
    type Discard<T> = number
    export function discard<T>(input:T):Box<Discard<T>,Discard<T>|T>
    export function record<T extends object>(input:T):T
    export function frozen<T extends object>(input:T):Readonly<T>
    export function needsId<T extends {id:number}>(input:T):T
  `)
  return `@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package cells
import dev.kjs.JsSignature
import dev.kjs.JsType
import dev.kjs.jsObject
@JsType("typed-cells","Box","value")
external interface Cell<T> { var value:T }
private external interface Child { var count:Int }
private external interface Row { var child:Child }
private external interface Wrong { var count:String }
private external interface ForeignNode
private external interface DifferentNode
@JsExport fun callbackNodes():dynamic {
    var calls=0
    val node=jsObject("name" to "leaf").unsafeCast<ForeignNode>()
    val render:()->ForeignNode = { calls++; node }
    val factory=jsObject("render" to render, "label" to "ready",
        "setup" to { i:Int -> { arrayOf(render()) } })
    val label:String=factory.label
    check(label=="ready" && calls==0)
    val first:ForeignNode=factory.render()
    val rows:Array<out ForeignNode> = factory.setup(1)()
    check(first===rows[0] && calls==2)
    return factory
}
@JsSignature("typeof import('typed-cells').wrap")
private fun <T> wrap(input:T):Cell<T> = js("({value:input})").unsafeCast<Cell<T>>()
@JsSignature("typeof import('typed-cells').discard")
private fun <T> badBox(input:T):Cell<T> = wrap(input)
@JsSignature("typeof import('typed-cells').record")
private fun <T:Any> record(input:T):T = input
@JsSignature("typeof import('typed-cells').frozen")
private fun <T:Any> frozen(input:T):T = input
@JsSignature("typeof import('typed-cells').needsId")
private fun <T:Any> needsId(input:T):T = input
@JsExport fun checkCells():Int {
    val cell=wrap(listOf(1,2))
    cell.value=listOf(3,4)
    var calls=0
    fun next():Row {
        calls++
        return jsObject("child" to jsObject("count" to 7)).unsafeCast<Row>()
    }
    val original=next()
    val view=record(original)
    val replacement=jsObject("count" to 11).unsafeCast<Child>()
    view.child=replacement
    check(original.child===replacement && calls==1)
    val value:Int = view.child.count
    val snapshot=frozen(original)
    val widened=record(jsObject("count" to 1).unsafeCast<Any>())
    check(widened.asDynamic().count==1)
    return value+cell.value.first()+snapshot.child.count
}`
}
