@file:Suppress("INVISIBLE_REFERENCE", "INVISIBLE_MEMBER")

package kotlin.js

import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.suspendCoroutine

/** The pull protocol uses Symbol.asyncIterator, never a string property.
 * Flow adapters live in the optional @evil-kt/coroutines package. */
@JsName("AsyncIterable")
external interface JsAsyncIterable<out T>

/** A structural thenable does not necessarily support Promise.catch or finally. */
@JsName("PromiseLike")
external interface JsPromiseLike<out T> {
    fun <R> then(onFulfilled: (T) -> R): JsPromiseLike<R>
    fun <R> then(onFulfilled: (T) -> R, onRejected: (dynamic) -> R): JsPromiseLike<R>
}

/** Preserve a JS rejection which is not a throwable (including null/undefined). */
class PromiseRejection(@JsName("reason") val reason: dynamic) : Exception("Promise rejected with a non-Error value")

private suspend fun <T> awaitResult(source: dynamic): T = suspendCoroutine { continuation ->
    // Assimilate foreign thenables with the engine's once-only resolution.
    val accept = { value: dynamic -> continuation.resume(value.unsafeCast<T>()) }
    val reject = { reason: dynamic ->
        continuation.resumeWithException(if (reason is Throwable) reason else PromiseRejection(reason))
    }
    js("Promise.resolve(source)").then(accept, reject)
}

/** For projects without kotlinx.coroutines. Its imported cancellable await wins. */
@kotlin.internal.LowPriorityInOverloadResolution
suspend fun <T> Promise<T>.await(): T = awaitResult(this)

suspend fun <T> JsPromiseLike<T>.await(): T = awaitResult(this)

// Native members win for regular functions. These fallbacks let a saved
// suspend callback or a reference pass through unchanged. The JS promise
// owns sequencing and rejection, including for the two-handler overload.
@kotlin.internal.LowPriorityInOverloadResolution
fun <T, R> Promise<T>.then(onFulfilled: suspend (T) -> R): Promise<R> =
    asDynamic().then(onFulfilled)

@kotlin.internal.LowPriorityInOverloadResolution
fun <T, R> Promise<T>.then(onFulfilled: suspend (T) -> R, onRejected: suspend (Throwable) -> R): Promise<R> =
    asDynamic().then(onFulfilled, onRejected)

@kotlin.internal.LowPriorityInOverloadResolution
fun <T> Promise<T>.catch(onRejected: suspend (Throwable) -> T): Promise<T> =
    asDynamic().catch(onRejected)

@kotlin.internal.LowPriorityInOverloadResolution
fun <T> Promise<T>.finally(onFinally: suspend () -> Unit): Promise<T> =
    asDynamic().finally(onFinally)

@kotlin.internal.LowPriorityInOverloadResolution
fun <T, R> JsPromiseLike<T>.then(onFulfilled: suspend (T) -> R): JsPromiseLike<R> =
    asDynamic().then(onFulfilled)

@kotlin.internal.LowPriorityInOverloadResolution
fun <T, R> JsPromiseLike<T>.then(onFulfilled: suspend (T) -> R, onRejected: suspend (dynamic) -> R): JsPromiseLike<R> =
    asDynamic().then(onFulfilled, onRejected)
