@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import kotlin.js.Promise
import dev.kjs.coroutines.*
import kotlinx.coroutines.*

private val scope = JsTaskScope()
@JsExport suspend fun invokeInScope(handler: suspend (String) -> Unit) {
    coroutineScope {
        val current = coroutineContext[Job]
        val native: suspend () -> Unit = {
            delay(1)
            check(kotlin.coroutines.coroutineContext[Job] === current)
            check(handler("book") === Unit)
        }
        check(native() === Unit)
    }
}

@JsExport fun stopTasks() = scope.dispose()
@JsExport fun go(signal: AbortSignal) = scope.promise(signal) {
    js("globalThis.steps.push('start')")
    try {
        val job = launch { delay(1); js("globalThis.steps.push('child')") }
        val a = async { delay(3); 41 }
        val n = a.asPromise().await()
        job.join()
        n + Promise.resolve(1).asDeferred().await()
    } finally { js("globalThis.steps.push('end')") }
}

@JsExport fun waitSignal(signal: AbortSignal, f: dynamic): Promise<String> = scope.promise(signal) {
    try {
        awaitAbortable<String> { abort -> f(abort) }
    } finally { js("globalThis.steps.push('cleanup')") }
}

@JsExport fun waitOnly(p: Promise<String>): Promise<String> = scope.promise { p.await() }

@JsExport fun listen(register: dynamic, failure: dynamic): (String) -> Unit {
    val tasks = JsTaskScope(scope)
    tasks.bind { dispose -> register(dispose) }
    return tasks.listener({ failure(it.message) }) { data ->
        delay(1)
        if (data == "fail") error("failed")
        js("globalThis.steps.push(data)")
    }
}
