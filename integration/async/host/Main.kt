@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import dev.kjs.coroutines.*
import kotlinx.coroutines.*
import `events.mjs`.default as Event

private suspend fun save(value: String): String {
    if (value == "pending") {
        js("globalThis.steps.push('start')")
        try { awaitCancellation() } finally { js("globalThis.steps.push('finish')") }
    }
    delay(1)
    if (value == "bad") error("rejected")
    return value.uppercase().also { js("globalThis.steps.push(it)") }
}
private fun <T> identity(value: T) = value
@JsExport fun mount(dispose: dynamic) {
    val scope = JsTaskScope()
    scope.bind { dispose(it) }
    val instance = identity(Event)
    with(scope) {
        instance(onSave = { save(it) })
        instance(::save)
        val callback: suspend (String) -> String = ::save
        instance(onSave = callback)
        instance { js("globalThis.steps.push('sync')") }
    }
}
