@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import npm.vue.reactive
import npm.vue.readonly
import npm.vue.toRaw
import npm.vue.ref

@JsExport
fun verifyVueCollections() {
    val original = mutableMapOf("a" to "first")
    val counts = reactive(original)
    check(counts["a"] == "first")
    counts["b"] = "next"
    check(original["b"] == "next")
    check(toRaw(counts).asDynamic() === original.asDynamic())
    check(counts.set("c","JS")["c"] == "JS")
    val items = mutableSetOf("ok")
    val proxy = reactive(items)
    check(proxy.add("new").has("new") && "new" in items)
    check(readonly(original)["a"] == "first" && readonly(items).has("ok"))
    val wrapped = ref(reactive(mutableSetOf("x")))
    check(wrapped.value.has("x"))

    val nested = mutableMapOf("a" to mutableSetOf("first"), "b" to mutableSetOf("second"))
    val exposed = reactive(nested)
    check(exposed["a"]!!.has("first"))
    exposed["b"]!!.add("extra")
    check("extra" in nested.getValue("b"))
    val inline = reactive(mutableMapOf("outer" to mutableSetOf("nested")))
    check(inline["outer"]!!.has("nested"))
    val hashed = reactive(hashMapOf("k" to hashSetOf(1)))
    check(hashed["k"]!!.has(1))
    val literal: String = reactive(mutableMapOf("k" to "value"))["k"]!!
    check(literal == "value")
}

