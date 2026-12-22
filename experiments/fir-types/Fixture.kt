package sample

import dev.kjs.jsinfer
import dev.kjs.JsView
import dev.kjs.JsSignature

@JsSignature("""
    <const Entries extends readonly (readonly [string, unknown])[]>
    (...entries: Entries): { [Pair in Entries[number] as Pair[0]]: Pair[1] }
""")
fun record(vararg entries: Pair<dynamic,dynamic>): jsinfer {
    val result = js("Object.create(null)")
    for ((key, value) in entries) result[key] = value
    return result
}

@JsSignature("<T, K extends keyof T>(value: T, key: K): T[K]")
fun field(value: dynamic, key: String): jsinfer = value[key]

fun <T> identity(value: T): T = value
fun <T> choose(x: T, y: T, flag: Boolean): T = if (flag) x else y
fun consume(value: @JsView("{ name: string }") jsinfer) {}
fun <T: @JsView("{ name: string }") jsinfer> bounded(obj: T): T = obj
fun user() = record("name" to "Ada", "meta" to record("rank" to 3))
fun annotated(): @JsView("{ name: string }") jsinfer = user()
