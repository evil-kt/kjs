@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import local.emitter.*
import kotlin.js.Promise

suspend fun load(s: String): String {
    js("globalThis.steps.push('begin:' + s)")
    val v: String = echo(s.uppercase()).await()
    js("globalThis.steps.push('end:' + s)")
    return v
}
suspend fun save(s: String) { load(s) }
fun sync(s: String): String { js("globalThis.steps.push('sync:' + s)"); return s }

@JsExport fun register() {
    val existing: suspend (String) -> String = { s -> load(s) }
    val ordinary: (String) -> String = { s -> sync(s) }
    on(::load)
    on(::save)
    on(existing)
    on { s -> load(s) }
    on { s -> sync(s) }
    on(ordinary)
    on(::sync)
    on { _: String -> throw IllegalStateException("failed") }
    on { s -> echo(s) }
    on { it.length }
}

@JsExport suspend fun use(): String {
    val x: Promise<String> = invoke { load(it) }
    val y: String = invoke { it.uppercase() }
    val z: Promise<String> = asyncOnly(::load)
    val a: Array<Promise<String>> = list { load(it) }
    return x.await() + y + z.await() + a[1].await()
}

@JsExport suspend fun go(): String {
    val callback: suspend (String) -> String = ::load
    val r: Promise<String> = choose { load(it) }
    check(choose(::sync).await() == "ok")
    val x: String = mapAny { load(it) }.await()
    val g: String = mapAny { it.uppercase() }.await()
    val items = results { load(it.data.title) }
    val nested: String = items[0].await()
    val callbackValue: Promise<String> = effects(::load) { val id: Double = it.id }
    anything { load(it) }
    unknownHandler(callback)
    strictVoid(::save)
    return r.await() + x + g + nested + callbackValue.await()
}

@JsExport fun more() {
    inlineEvent { run { load(it) } }
    observer { reject(it).await() }
    ignore { load(it) }
    on { val task: suspend (String) -> String = { s -> load(s) }; sync(it) }
    on { throwAfter(it) }
}
private suspend fun throwAfter(value: String): String = reject(value).await()
@JsExport suspend fun mixed(): String {
    val z = promiseCallback { echo(it) }
    canWait { save(it) }.await()
    return z.await()
}
