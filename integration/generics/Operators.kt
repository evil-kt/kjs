@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package types

import dev.kjs.tables.*
import dev.kjs.npm.vue.*

@JsExport
fun dictionaries(): String {
    val d = dictionary()
    val y: String = d["a"]
    d["email"] = "x"
    val m = mixed()
    val name: String = m["name"]
    val count: Double = m["count"]
    m["count"] = 5.0
    val score: Double = scores()["score"]
    val flags = primitive()
    if (flags["ok"]) flags["done"] = true
    val ints = open(2)
    ints["other"] = 9
    val n: Int = alias(ints)["other"]
    val a = record("name" to "abc")
    index(a)["key"].name += "!"
    val b = mergeProps(a, record("count" to 4))
    val c: Any? = b["count"]
    return "$y/$name/" + d["email"] + "/$count/" + m.count + "/$score/$n/" + flags["done"] + "/" + a.name + "/$c"
}

@JsExport
fun callOperators(): String {
    val f = dispatch()
    val data: String = f("read", 1, "test")
    val g = alias(variadic())
    val empty: String = g()
    val n: Double = event()("ok")
    val x: String = sender("x")("done", "y")
    val obj = counter(1)
    val initial: Int = readInitial(obj)
    val answer: Int = obj(7)
    obj.label = "renamed"
    return "$data|$empty|$n|$x|$initial|$answer|" + obj.label
}

@JsExport
fun slotReader(): () -> Int {
    val main = useSlots()["default"]
    return { if (main != null) main("Kotlin", 3).size else 0 }
}

private fun checkSfcTypes() {
    val emit = defineEmits(arrayOf("save", "paste"))
    emit("save", 42, "item")
    emit("paste")
    val slot: Any? = defineSlots()["default"]
    val cl: String = useCssModule()["book"]
    val attr: Any? = useAttrs()["label"]
    val factory: () -> Boolean = { true }
    val result = withDefaults(record("active" to true), record("active" to factory))
    val selected: Boolean = result.active
    val props = guardReactiveProps(record("id" to 1, "name" to "Ada"))
    val hasRef: Boolean? = props?.ref_for
}
