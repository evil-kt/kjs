package types

import dev.kjs.tables.*
import dev.kjs.npm.vue.*

fun incorrect() {
    dictionary()["key"] = 15
    scores()["score"] = 1.0
    val a: Boolean = dictionary()["a"]
    mixed()["name"] = "hi"
    mixed()["count"] = "invalid"
    val b: Int = mixed()["name"]
    val c: Boolean = primitive()[true]
    open(1)["n"] = "hi"
    val d: Double = alias(index(false))["ok"]
    val send = alias(defineEmits(arrayOf("save","paste")))
    send("xx", 1)
    sender("x")("bad", "x")
    event()("bad")
    val wrong: String = dispatch()("bad", 1)
    variadic()("x", true)
    counter(1)("invalid")
    counter("A").initial = "B"
    val factory: () -> Boolean = { true }
    withDefaults(record("active" to true), record("active" to factory)).active = false
    withDefaults(record("active" to true), record("active" to true))
}
