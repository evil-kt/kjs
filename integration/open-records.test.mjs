import assert from "node:assert/strict"
import test from "node:test"
import {fixture,run,temp,tsCheck} from "./coroutine-fixture.mjs"

test("open dictionaries share normalized value types, retaining only initializer fields",async t=>{
  const app=fixture(temp(t),"headers")
  app.put("src/Headers.kt",`import dev.kjs.jsDictionary
import kotlin.js.undefined

fun headers(key: String, add: Boolean) = run {
    val result = jsDictionary("Accept" to "text/plain", "x-initial" to "present")
    val alias = result
    val initial: String = alias.Accept
    alias["Content-Type"] = "application/json"
    result[key] = initial
    if (add) alias["optional"] = "yes"
    val maybe: String? = result["optional"]
    alias.Accept = "updated"
    result
}
fun fresh(key: String) = jsDictionary(key to 1)
fun empty() = jsDictionary<String>()
fun explicit() = jsDictionary<String?>("Accept" to null)
fun absent() = jsDictionary<String?>().also { it["value"] = undefined }
`)
  await app.compile()
  run(app.root,`
    import assert from "node:assert/strict"
    import {headers,fresh,empty,explicit,absent} from "./dist/headers.mjs"
    const h=headers("__proto__",false)
    assert.equal(Object.getPrototypeOf(h),null)
    assert.deepEqual(Object.keys(h),["Accept","x-initial","Content-Type","__proto__"])
    assert.equal(h.Accept,"updated")
    assert.equal(h.__proto__,"text/plain")
    assert.equal(h["Content-Type"],"application/json")
    assert.equal(headers("other",true).optional,"yes")
    assert.equal(fresh("one").one,1)
    assert.equal(explicit().Accept,null)
    assert.equal(Object.hasOwn(empty(),"value"),false)
    const given=absent()
    assert.equal(Object.hasOwn(given,"value"),true)
    assert.equal(given.value,undefined)`)
  tsCheck(app.put("consumer.mts",`import {headers,fresh,empty} from "./dist/headers.mjs"
const h=headers("other",true)
const initial:string=h.Accept
const maybe:string|undefined=h["Content-Type"]
empty()["key"]="text"
fresh("count").count=2
// @ts-expect-error index is typed
h["extra"]=42
// @ts-expect-error a later conditional assignment cannot create a guaranteed key
const absent:string=h.optional`))
  app.put("src/Invalid.kt",`import dev.kjs.*
fun bad(key: String) {
    val row = headers(key, false)
    row["Content-Type"] = 3
    row[key] = false
    val missing: String = row[key]
    row.optional
    val closed = jsObject("Accept" to "yes")
    closed["bad"] = 1
    closed.Acceppt
    row.Accept = 1
}`)
  await assert.rejects(app.compile(),err=>{
    for (const line of [4,5,6,7,9,10,11]) assert.match(err.message,new RegExp("Invalid.kt:"+line+":"))
    return true
  })
})
