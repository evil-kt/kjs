package dev.kjs.coroutines

import kotlin.js.JsAsyncIterable
import kotlin.js.Promise
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow

private fun result(value: dynamic, done: Boolean): dynamic = js("({value: value, done: done})")

/** Cold, independent iterator per collection. Only requests are queued.
 * Every emission suspends until another next(), even with a fast producer. */
fun <T> Flow<T>.asAsyncIterable(scope: CoroutineScope): JsAsyncIterable<T> {
    val iterable = js("({})")
    iterable[js("Symbol.asyncIterator")] = { PullIterator(this, scope).protocol() }
    return iterable.unsafeCast<JsAsyncIterable<T>>()
}

private class PullIterator<T>(val source: Flow<T>, val scope: CoroutineScope) {
    // Keep ownership of each resolver until it is settled. A cancelled
    // receive can discard a channel element between dispatch and resume.
    private val requests = ArrayDeque<CompletableDeferred<dynamic>>()
    private val demand = Channel<Unit>(Channel.CONFLATED)
    private var worker: Job? = null
    private var closing = false
    private val closed = CompletableDeferred<Unit>()

    fun protocol(): dynamic {
        val iterator = js("({})")
        iterator[js("Symbol.asyncIterator")] = { iterator }
        iterator.next = { next() }
        iterator["return"] = { value: dynamic -> close(value) }
        iterator["throw"] = { reason: dynamic ->
            close(null).asDynamic().then({ _: dynamic -> js("Promise.reject(reason)") })
        }
        return iterator
    }

    private fun next(): Promise<dynamic> {
        if (closing || closed.isCompleted) return Promise.resolve(result(js("undefined"), true))
        val request = CompletableDeferred<dynamic>()
        requests.addLast(request)
        if (worker == null) {
            var failure: Throwable? = null
            val job = scope.launch(start = CoroutineStart.LAZY) {
                try {
                    source.collect { value ->
                        currentCoroutineContext().ensureActive()
                        requests.removeFirst().complete(result(value, false))
                        while (requests.isEmpty()) demand.receive()
                    }
                } catch (cause: Throwable) {
                    failure = cause
                }
            }
            worker = job
            job.invokeOnCompletion { cause -> finish(failure ?: cause) }
            job.start()
        } else {
            demand.trySend(Unit).getOrThrow()
        }
        return request.asPromise()
    }

    private fun finish(cause: Throwable?) {
        val done = result(js("undefined"), true)
        val first = requests.removeFirstOrNull()
        if (!closing && cause != null) first?.completeExceptionally(cause) else first?.complete(done)
        while (requests.isNotEmpty()) requests.removeFirst().complete(done)
        demand.close()
        if (closing && cause != null && cause !is CancellationException) closed.completeExceptionally(cause)
        else closed.complete(Unit)
    }

    private fun close(value: dynamic): Promise<dynamic> {
        if (!closing && !closed.isCompleted) {
            closing = true
            worker?.cancel() ?: finish(null)
        }
        return closed.asPromise().then { result(value, true) }
    }
}

/** Read a single result at a time. Early downstream termination (including
 * take and cancellation) runs the producer's optional return() exactly once. */
fun <T> JsAsyncIterable<T>.asFlow(): Flow<T> = flow {
    val iterator = this@asFlow.asDynamic()[js("Symbol.asyncIterator")]()
    var done = false
    var failure: Throwable? = null
    try {
        while (true) {
            currentCoroutineContext().ensureActive()
            val item = waitFor<dynamic> { iterator.next().unsafeCast<Promise<dynamic>>() }
            if (item.done == true) {
                done = true
                break
            }
            emit(item.value.unsafeCast<T>())
        }
    } catch (cause: Throwable) {
        failure = cause
        throw cause
    } finally {
        if (!done && iterator["return"] != null) {
            try {
                withContext(NonCancellable) {
                    waitFor<dynamic> { iterator["return"]().unsafeCast<Promise<dynamic>>() }
                }
            } catch (cleanup: Throwable) {
                if (failure == null) throw cleanup
                failure.addSuppressed(cleanup)
            }
        }
    }
}
