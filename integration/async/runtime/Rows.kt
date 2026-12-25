@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import kotlin.js.JsAsyncIterable
import dev.kjs.coroutines.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import local.rowsApi.*

private val scope = JsTaskScope()
@JsExport fun rows(limit: Int): JsAsyncIterable<Int> = flow {
    try {
        for (i in 1..limit) {
            js("globalThis.steps.push(i)")
            emit(i)
        }
        if (limit<0) error("upstream")
    } finally {
        withContext(NonCancellable) { delay(1) }
        js("globalThis.steps.push('clean')")
    }
}.asAsyncIterable(scope)
@JsExport fun emptyRows() = emptyFlow<Int>().asAsyncIterable(scope)
@JsExport fun waitRows() = flow<Int> { try { awaitCancellation() } finally { js("globalThis.steps.push('cancelled')") } }.asAsyncIterable(scope)
@JsExport suspend fun titles(early: Boolean): String {
    val flow = read().asFlow().map { it.title }
    return (if (early) flow.take(1) else flow).toList().joinToString(",")
}

@JsExport suspend fun sum(items: JsAsyncIterable<Int>): Int = items.asFlow().toList().sum()
@JsExport fun stop() = scope.dispose()
