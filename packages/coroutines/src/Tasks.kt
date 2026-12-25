package dev.kjs.coroutines

import kotlin.coroutines.EmptyCoroutineContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.js.Promise
import kotlin.js.PromiseRejection
import kotlinx.coroutines.*

/** Structural subset shared by browsers and Node, with no DOM global on import. */
external interface AbortSignal {
    val aborted: Boolean
    val reason: dynamic
    fun addEventListener(type: String, callback: () -> Unit)
    fun removeEventListener(type: String, callback: () -> Unit)
}

internal external class AbortController {
    val signal: AbortSignal
    fun abort()
}

class SignalCancellation(@JsName("reason") val reason: dynamic) : CancellationException("Aborted by JavaScript")

/** Owns its children only. The host supplies a lifecycle and an error policy. */
class JsTaskScope(parent: CoroutineScope? = null) : CoroutineScope {
    private val owner = SupervisorJob(parent?.coroutineContext?.get(Job))
    override val coroutineContext = (parent?.coroutineContext ?: EmptyCoroutineContext) + owner

    fun dispose() = owner.cancel()

    fun bind(register: (() -> Unit) -> Unit): JsTaskScope = apply { register(::dispose) }

    fun onDispose(cleanup: () -> Unit): DisposableHandle = owner.invokeOnCompletion { cleanup() }

    /** An incoming signal cancels this task and its children, never siblings. */
    fun <T> promise(signal: AbortSignal? = null, block: suspend CoroutineScope.() -> T): Promise<T> {
        val task = async(start = CoroutineStart.LAZY, block = block)
        if (signal != null) {
            val abort: () -> Unit = { task.cancel(SignalCancellation(signal.reason)) }
            if (signal.aborted) abort()
            else {
                signal.addEventListener("abort", abort)
                task.invokeOnCompletion { signal.removeEventListener("abort", abort) }
                if (signal.aborted) abort()
            }
        }
        task.start()
        return task.asPromise()
    }

    /** Explicit opt-in for a void host which discards callback results. */
    fun <T> listener(
        onError: (Throwable) -> Unit,
        block: suspend CoroutineScope.(T) -> Unit
    ): (T) -> Unit = { value ->
        launch {
            try {
                coroutineScope { block(value) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Throwable) {
                onError(failure)
            }
        }
    }
}

/** The caller owns the request it creates. Merely awaiting an existing
 * promise cannot abort a request shared with other consumers. */
suspend fun <T> awaitAbortable(request: (AbortSignal) -> Promise<T>): T {
    val controller = AbortController()
    return waitFor(controller) { request(controller.signal) }
}

internal suspend fun <T> waitFor(controller: AbortController? = null, request: () -> Promise<T>): T =
    suspendCancellableCoroutine { continuation ->
        if (!continuation.isActive) return@suspendCancellableCoroutine
        if (controller!=null) continuation.invokeOnCancellation { controller.abort() }
        val accept = { value: T -> if (continuation.isActive) continuation.resume(value) }
        val reject = { reason: dynamic ->
            if (continuation.isActive)
                continuation.resumeWithException(if (reason is Throwable) reason else PromiseRejection(reason))
        }
        try {
            Promise.resolve(request()).asDynamic().then(accept, reject)
        } catch (failure: Throwable) {
            reject(failure)
        }
    }
