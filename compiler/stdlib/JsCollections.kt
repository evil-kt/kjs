/*
 * kjs Kotlin/JS collections. Licensed under Apache 2.0 (see LICENSE).
 */
@file:OptIn(kotlin.js.ExperimentalJsCollectionsApi::class)

package kotlin.collections

import kotlin.internal.LowPriorityInOverloadResolution
import kotlin.js.collections.*

// TypeScript Map and Set results have genuine JS slots, but do not implement
// Kotlin collection interfaces. Access them directly instead of casting them
// to HashMap/HashSet. Kotlin members and MutableMap.set take precedence.
public val <K, V> JsReadonlyMap<K, V>.size: Int get() = asDynamic().size
public fun <K, V> JsReadonlyMap<K, V>.has(key: K): Boolean = asDynamic().has(key)
public operator fun <K, V> JsReadonlyMap<K, V>.get(key: K): V? = asDynamic().get(key)

@LowPriorityInOverloadResolution
public operator fun <K, V> JsReadonlyMap<K, V>.contains(key: K): Boolean = has(key)

@LowPriorityInOverloadResolution
@IgnorableReturnValue
public operator fun <K, V> JsMap<K, V>.set(key: K, value: V): JsMap<K, V> = asDynamic().set(key, value)

@IgnorableReturnValue
public fun <K, V> JsMap<K, V>.delete(key: K): Boolean = asDynamic().delete(key)
public fun <K, V> JsMap<K, V>.clear() { asDynamic().clear() }

public val <E> JsReadonlySet<E>.size: Int get() = asDynamic().size
public fun <@kotlin.internal.OnlyInputTypes E> JsReadonlySet<E>.has(element: E): Boolean = asDynamic().has(element)

@LowPriorityInOverloadResolution
public operator fun <@kotlin.internal.OnlyInputTypes E> JsReadonlySet<E>.contains(element: E): Boolean = has(element)

@IgnorableReturnValue
public fun <E> JsSet<E>.add(element: E): JsSet<E> = asDynamic().add(element)
@IgnorableReturnValue
public fun <E> JsSet<E>.delete(element: E): Boolean = asDynamic().delete(element)
public fun <E> JsSet<E>.clear() { asDynamic().clear() }

// These iterators consume the JS iterator lazily, with JS iteration semantics.
// Do not assume that a plain JS collection carries kjs's modification counter.
private class JsCursor<E>(private val source: dynamic, private val read: (dynamic) -> E) : Iterator<E> {
    private var item: dynamic = null
    override fun hasNext(): Boolean {
        if (item == null) item = source.next()
        return item.done != true
    }
    override fun next(): E {
        if (!hasNext()) throw NoSuchElementException()
        val value = item.value
        item = null
        return read(value)
    }
}

private class JsEntry<K, V>(override val key: K, override val value: V) : Map.Entry<K, V> {
    override fun hashCode(): Int = AbstractMap.entryHashCode(this)
    override fun equals(other: Any?): Boolean = AbstractMap.entryEquals(this, other)
    override fun toString(): String = AbstractMap.entryToString(this)
}

public fun <K, V> JsReadonlyMap<K, V>.keys(): Iterator<K> = JsCursor(asDynamic().keys()) { it }
public fun <K, V> JsReadonlyMap<K, V>.values(): Iterator<V> = JsCursor(asDynamic().values()) { it }
public fun <K, V> JsReadonlyMap<K, V>.entries(): Iterator<Map.Entry<K, V>> =
    JsCursor(asDynamic().entries()) { JsEntry<K, V>(it[0], it[1]) }

@LowPriorityInOverloadResolution
public operator fun <K, V> JsReadonlyMap<K, V>.iterator(): Iterator<Map.Entry<K, V>> = entries()

public fun <K, V> JsReadonlyMap<K, V>.forEach(action: (V, K) -> Unit) { asDynamic().forEach(action) }
public fun <E> JsReadonlySet<E>.values(): Iterator<E> = JsCursor(asDynamic().values()) { it }
public fun <E> JsReadonlySet<E>.keys(): Iterator<E> = values()
public fun <E> JsReadonlySet<E>.entries(): Iterator<Pair<E, E>> =
    JsCursor(asDynamic().entries()) { Pair<E, E>(it[0], it[1]) }

@LowPriorityInOverloadResolution
public operator fun <E> JsReadonlySet<E>.iterator(): Iterator<E> = values()

@LowPriorityInOverloadResolution
public fun <E> JsReadonlySet<E>.forEach(action: (E) -> Unit) { asDynamic().forEach(action) }

