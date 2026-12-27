import assert from "node:assert/strict"
import test from "node:test"
import {mkdirSync,symlinkSync} from "node:fs"
import {join} from "node:path"
import {fixture,run,temp,tsCheck} from "./coroutine-fixture.mjs"

test("binary DOM views keep identity, offsets and element kinds at the Kotlin/TS boundary",async t=>{
  const app=fixture(temp(t),"views",{},{platform:"browser",typescript:{fallback:"typescript"}})
  app.put("src/codec.ts",`export type Bytes = Uint8Array
export function read(value: Bytes): Bytes { return value }
export function inspect(input: Uint8Array, callback:(view:DataView)=>number):number {
  return callback(new DataView(input.buffer,input.byteOffset,input.byteLength))
}
export function buffer(input: ArrayBuffer):ArrayBuffer {return input}`)
  app.put("src/Views.kt",`import dev.kjs.*
import org.khronos.webgl.*
import local.codec.read
import local.codec.inspect
import local.codec.buffer
private typealias Bytes = Uint8Array
@JsSignature("<const E extends readonly (readonly [string,unknown])[]>(...entries:E): { [P in E[number] as P[0]]: P[1] }")
private fun make(vararg entries: Pair<String, dynamic>): dynamic {
    val record = js("Object.create(null)")
    for ((key,value) in entries) record[key] = value
    return record
}
fun options(input: Bytes) = jsObject("bytes" to read(input).subarray(1, 4), "buffer" to buffer(input.buffer))
fun snapshot(input: Bytes?) = make("raw" to input)
fun offset(input: Bytes): Double = inspect(input) { it.byteOffset.toDouble() }
fun data(view: DataView) = jsObject("value" to view)
fun arrays(a: Int8Array,b: Uint8ClampedArray,c: Int16Array,d: Uint16Array,e: Int32Array,
           f: Uint32Array,g: Float32Array,h: Float64Array) =
    jsObject("a" to a,"b" to b,"c" to c,"d" to d,"e" to e,"f" to f,"g" to g,"h" to h)`)
  await app.compile()
  run(app.root,`
    import assert from "node:assert/strict"
    import {options,offset,data,arrays,snapshot} from "./dist/views.mjs"
    const backing=new ArrayBuffer(64), view=new Uint8Array(backing,4,8)
    const record=options(view)
    assert.equal(record.buffer,backing)
    assert.equal(record.bytes.buffer,backing)
    assert.equal(record.bytes.byteOffset,5)
    assert.equal(record.bytes.byteLength,3)
    assert.equal(offset(view),4)
    assert.equal(snapshot(view).raw,view)
    assert.equal(snapshot(null).raw,null)
    const dv=new DataView(backing,4,2)
    assert.equal(data(dv).value,dv)
    const inputs=[Int8Array,Uint8ClampedArray,Int16Array,Uint16Array,Int32Array,Uint32Array,Float32Array,Float64Array].map(C=>new C(backing))
    Object.values(arrays(...inputs)).forEach((value,i)=>assert.equal(value,inputs[i]))`)
  tsCheck(app.put("consumer.mts",`import {options,data,snapshot} from "./dist/views.mjs"
const v = new Uint8Array(8)
const b:Uint8Array=options(v).bytes
const nullable:Uint8Array|null=snapshot(v).raw
const dv:DataView=data(new DataView(v.buffer)).value
// @ts-expect-error element kind
options(new Float32Array(8))
// @ts-expect-error a buffer is not a view
data(v.buffer)
// @ts-expect-error this Kotlin declaration needs ArrayBuffer, not SharedArrayBuffer
options(new Uint8Array(new SharedArrayBuffer(8)))
// @ts-expect-error a binary field is not a string
const invalid:string=options(v).bytes`))
  app.put("src/Bad.kt",`import local.codec.read
import local.codec.buffer
class Uint8Array(val byteLength:Int)
fun fake() = read(Uint8Array(1))
fun wrong() = read(org.khronos.webgl.Float32Array(4))
fun notBuffer(bytes:org.khronos.webgl.Uint8Array) = buffer(bytes)`)
  await assert.rejects(app.compile(),err=>{
    for(const n of [4,5,6]) assert.match(err.message,new RegExp("Bad.kt:"+n+":"))
    return true
  })
})

for (const platform of ["node",["kotlin","es"]]) test("missing DOM binary declarations on "+platform,async t=>{
  const app=fixture(temp(t),"views",{},{platform})
  if (platform === "node") {
    mkdirSync(join(app.root,"node_modules"))
    symlinkSync(join(import.meta.dirname,"../node_modules/@types"),join(app.root,"node_modules/@types"),"junction")
  }
  app.put("src/codec.ts","export function data() { return { view: new Uint8Array(1) } }")
  app.put("src/Views.kt","import local.codec.data\nfun value() = data()\n")
  await assert.rejects(app.compile(),/Views\.kt:2:.*Uint8Array.*DOM platform library/)
})
