/*
 * Copyright 2010-2026 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Modified for kjs. JS Map storage for the Kotlin HashMap actual.
 * Licensed under the Apache License, Version 2.0 (see LICENSE).
 */
@file:OptIn(kotlin.js.ExperimentalJsCollectionsApi::class, kotlin.js.ExperimentalJsExport::class)

package kotlin.collections

import kotlin.collections.MutableMap.MutableEntry
import kotlin.js.collections.JsMap
import kotlin.js.collections.JsReadonlyMap

public actual open class HashMap<K, V> public actual constructor() : JsMap<K, V>(), MutableMap<K, V> {
    internal val state: NativeHashState get() = asDynamic()[nativeHashState]

    init { initNativeHash(this) }

    public actual constructor(initialCapacity: Int) : this() {
        require(initialCapacity >= 0) { "Negative initial capacity: $initialCapacity" }
    }
    public actual constructor(initialCapacity: Int, loadFactor: Float) : this(initialCapacity) {
        require(loadFactor > 0) { "Non-positive load factor: $loadFactor" }
    }
    public actual constructor(original: Map<out K, V>) : this() {
        putAll(original)
    }

    actual override val size: Int get() = asDynamic().size
    actual override fun isEmpty(): Boolean = size == 0

    // Keep JavaScript's chainable set(), boolean delete(), undefined on
    // missing get(), and native keys/values/entries. Kotlin methods have
    // their own IR names. Dispatch through the receiver for Vue proxies.
    @JsName("set")
    internal fun jsSet(key: K, value: V): HashMap<K, V> {
        state.ensureMutable()
        val n = size
        js("Map.prototype.set").call(this, key, value)
        if (size != n) state.changed()
        return this
    }

    @JsName("delete")
    internal fun jsDelete(key: K): Boolean {
        state.ensureMutable()
        if (!js("Map.prototype.delete").call(this, key).unsafeCast<Boolean>()) return false
        state.changed()
        return true
    }

    @JsName("clear")
    internal fun jsClear() {
        state.ensureMutable()
        if (size != 0) {
            js("Map.prototype.clear").call(this)
            state.changed()
        }
    }

    actual override fun clear() = jsClear()
    actual override fun containsKey(key: K): Boolean = asDynamic().has(state.resolve(this, key))
    actual override fun containsValue(value: V): Boolean = values.any { it == value }

    actual override operator fun get(key: K): V? {
        val resolved = state.resolve(this, key)
        val result = asDynamic().get(resolved)
        return if (result === undefined && !asDynamic().has(resolved).unsafeCast<Boolean>()) null else result
    }

    @IgnorableReturnValue
    actual override fun put(key: K, value: V): V? {
        val resolved = state.resolve(this, key)
        val present = asDynamic().has(resolved).unsafeCast<Boolean>()
        val old = if (present) asDynamic().get(resolved) else null
        val previous = state.index
        jsSet(resolved, value)
        if (!present) state.inserted(previous, resolved, size)
        return old
    }

    actual override fun putAll(from: Map<out K, V>) {
        state.ensureMutable()
        for ([key, value] in from) put(key, value)
    }

    @IgnorableReturnValue
    actual override fun remove(key: K): V? {
        val resolved = state.resolve(this, key)
        val old = asDynamic().get(resolved)
        return if (erase(resolved)) old else null
    }

    internal fun erase(key: K): Boolean {
        val previous = state.index
        if (!jsDelete(key)) return false
        state.erased(previous, key, size)
        return true
    }

    private val views: NativeMapViews<K, V> get() {
        val old = mapViews.get(this)
        if (old != null) return old
        val result = NativeMapViews(this)
        mapViews.set(this, result)
        return result
    }

    actual override val keys: MutableSet<K> get() = views.keys
    actual override val values: MutableCollection<V> get() = views.values
    actual override val entries: MutableSet<MutableEntry<K, V>> get() = views.entries

    override fun equals(other: Any?): Boolean =
        other === this || other is Map<*, *> && other.size == size && entries == other.entries

    override fun hashCode(): Int = entries.hashCode()
    override fun toString(): String = entries.joinToString(", ", "{", "}") {
        string(it.key) + "=" + string(it.value)
    }
    private fun string(value: Any?) = if (value === this) "(this Map)" else value.toString()

    @ExperimentalJsExport
    @ExperimentalJsCollectionsApi
    @SinceKotlin("2.0")
    override fun asJsMapView(): JsMap<K, V> = this

    @ExperimentalJsExport
    @ExperimentalJsCollectionsApi
    @SinceKotlin("2.0")
    override fun asJsReadonlyMapView(): JsReadonlyMap<K, V> = this
}

// Use the original Kotlin live view implementations. Cache per receiver so
// a reactive proxy's views cannot accidentally bypass it via the raw map.
private val mapViews = js("new WeakMap()")

private class NativeMapViews<K, V>(private val map: HashMap<K, V>) : InternalMap<K, V> {
    val keys = HashMapKeys(this)
    val values = HashMapValues(this)
    val entries = HashMapEntrySet(this)
    override val size: Int get() = map.size
    override fun clear() = map.clear()
    override fun checkIsMutable() = map.state.ensureMutable()
    override fun build() = map.state.seal()
    override fun put(key: K, value: V): V? = map.put(key, value)
    override fun putAll(from: Map<out K, V>) = map.putAll(from)
    override fun get(key: K): V? = map[key]
    override fun contains(key: K) = map.containsKey(key)
    override fun containsValue(value: V) = map.containsValue(value)
    override fun containsEntry(entry: Map.Entry<K, V>) = containsOtherEntry(entry)
    override fun containsOtherEntry(entry: Map.Entry<*, *>): Boolean {
        val key = entry.key.unsafeCast<K>()
        return map.containsKey(key) && map[key] == entry.value
    }
    override fun remove(key: K) = map.remove(key)
    override fun removeKey(key: K): Boolean = map.erase(map.state.resolve(map, key))
    override fun removeEntry(entry: Map.Entry<K, V>): Boolean {
        checkIsMutable()
        return containsEntry(entry) && removeKey(entry.key)
    }
    override fun removeValue(value: V): Boolean {
        checkIsMutable()
        val it = valuesIterator()
        while (it.hasNext()) if (it.next() == value) {
            it.remove()
            return true
        }
        return false
    }
    override fun keysIterator(): MutableIterator<K> =
        NativeHashIterator<K, K>(map, { it }, { map.erase(it) })
    override fun valuesIterator(): MutableIterator<V> =
        NativeHashIterator<K, V>(map, { map.asDynamic().get(it) }, { map.erase(it) })
    override fun entriesIterator(): MutableIterator<MutableEntry<K, V>> =
        NativeHashIterator<K, MutableEntry<K, V>>(map, { NativeEntry(map, it) }, { map.erase(it) })
}

private class NativeEntry<K, V>(private val map: HashMap<K, V>, override val key: K) : MutableEntry<K, V> {
    private val revision = map.state.revision
    override val value: V get() {
        map.state.checkRevision(revision)
        return map.asDynamic().get(key)
    }
    override fun setValue(newValue: V): V {
        val old = value
        map.jsSet(key, newValue)
        return old
    }
    override fun hashCode(): Int = AbstractMap.entryHashCode(this)
    override fun equals(other: Any?): Boolean = AbstractMap.entryEquals(this, other)
    override fun toString(): String = AbstractMap.entryToString(this)
}

public fun <V> stringMapOf(vararg pairs: Pair<String, V>): HashMap<String, V> =
    HashMap<String, V>().apply { putAll(pairs) }

