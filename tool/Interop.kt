@file:OptIn(ExperimentalJsCollectionsApi::class)
@file:Suppress("UNUSED_PARAMETER")

package kotlin.js

import kotlin.js.collections.*

@JsName("Iterable")
external interface JsIterable<out T>

@JsName("Iterator")
external interface JsIterator<out T>

@JsName("IterableIterator")
external interface JsIterableIterator<out T> : JsIterator<T>, JsIterable<T>

// JS pulls one element per next(). Kotlin can call hasNext repeatedly.
// Neither null nor undefined can serve as an end-of-stream sentinel.
private class Pull<T>(private val cursor: dynamic) : Iterator<T> {
    private var done = false
    private var buffered: dynamic = null
    override fun hasNext(): Boolean {
        if (done) return false
        if (buffered==null) {
            val result = cursor.next()
            check(js("Object(result) === result") as Boolean) { "Invalid JS iterator result" }
            if (js("!!result.done") as Boolean) done = true else buffered = result
        }
        return !done
    }
    override fun next(): T {
        if (!hasNext()) throw NoSuchElementException()
        val value = buffered.value
        buffered = null
        return value.unsafeCast<T>()
    }
    fun close() {
        if (done) return
        done = true
        buffered = null
        val c = cursor
        val finish = c["return"]
        if (finish!=null) {
            val result=finish.call(c)
            check(js("Object(result) === result") as Boolean) { "Invalid JS iterator return()" }
        }
    }
}

private fun <T> openIterator(source: JsIterable<T>): JsIterator<T> = js("source[Symbol.iterator]()")
operator fun <T> JsIterable<T>.iterator(): Iterator<T> = Pull(openIterator(this))
fun <T> JsIterator<T>.asKotlinIterator(): Iterator<T> = Pull(this)
fun <T> JsIterable<T>.asKotlinSequence(): Sequence<T> = Sequence { iterator() }

// A plain Kotlin for-loop has no close-on-break contract. The scoped API
// invokes IteratorClose on an early return or exception, once per iterator.
fun <T,R> JsIterator<T>.useIterator(block: (Iterator<T>) -> R): R {
    val iterator = Pull<T>(this)
    try {
        val result = block(iterator)
        iterator.close()
        return result
    } catch (failure: Throwable) {
        try { iterator.close() } catch (_: Throwable) {}
        throw failure
    }
}
fun <T,R> JsIterable<T>.useElements(block: (Iterator<T>) -> R): R = openIterator(this).useIterator(block)

fun <T> Iterator<T>.asJsIterator(onClose: () -> Unit = {}): JsIterableIterator<T> {
    val more = { hasNext() }
    val pull = { next() }
    return js("""
      (function() {
        var closed = false;
        function finish() {
          if (!closed) { closed = true; onClose(); }
          return {done:true, value:void 0};
        }
        var cursor = { next:function() {
          if (closed) return finish();
          try {
            if (!more()) return finish();
            return { done:false, value:pull() };
          } catch (error) {
            try { finish(); } finally { throw error; }
          }
        }, 'return':finish };
        cursor[Symbol.iterator] = function(){ return this; };
        return cursor;
      })()
    """)
}

private fun <T> iterableOf(factory: () -> JsIterator<T>): JsIterable<T> {
    val result = js("({})")
    result[js("Symbol.iterator")] = factory
    return result
}
fun <T> Sequence<T>.asJsIterable(onClose: () -> Unit = {}): JsIterable<T> =
    iterableOf { iterator().asJsIterator(onClose) }

fun <T> Iterable<T>.asJsIterable(): JsIterable<T> {
    val value = asDynamic()
    if (js("typeof value[Symbol.iterator] === 'function'") as Boolean) return unsafeCast<JsIterable<T>>()
    return iterableOf { iterator().asJsIterator() }
}

private fun nativeArray(value: Any): Boolean = js("Array.isArray(value)")
private fun nativeMap(value: Any): Boolean = js("value instanceof Map")
private fun nativeSet(value: Any): Boolean = js("value instanceof Set")

// Test both protocols before promising zero-copy identity. No unverified
// cast from an arbitrary JS array/map/set to a Kotlin implementation.
fun <E> List<E>.nativeArrayOrNull(): JsReadonlyArray<E>? =
    if (nativeArray(this)) unsafeCast<JsReadonlyArray<E>>() else null
fun <E> JsReadonlyArray<E>.kotlinListOrNull(): List<E>? =
    if (this is List<*>) unsafeCast<List<E>>() else null
fun <K,V> Map<K,V>.nativeMapOrNull(): JsReadonlyMap<K,V>? =
    if (nativeMap(this)) unsafeCast<JsReadonlyMap<K,V>>() else null
fun <K,V> JsReadonlyMap<K,V>.kotlinMapOrNull(): Map<K,V>? =
    if (this is Map<*,*>) unsafeCast<Map<K,V>>() else null
fun <T> Set<T>.nativeSetOrNull(): JsReadonlySet<T>? =
    if (nativeSet(this)) unsafeCast<JsReadonlySet<T>>() else null
fun <T> JsReadonlySet<T>.kotlinSetOrNull(): Set<T>? =
    if (this is Set<*>) unsafeCast<Set<T>>() else null
