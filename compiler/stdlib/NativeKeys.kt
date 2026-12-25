/*
 * Copyright 2010-2026 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Modified for kjs. Shared key lookup and iteration for native Map and Set.
 * Licensed under the Apache License, Version 2.0 (see LICENSE).
 */
package kotlin.collections

// A symbol keeps bookkeeping out of string keys and Object.keys. It is also
// visible through a collection proxy, unlike a WeakMap keyed by the receiver.
internal val nativeHashState: dynamic = js("Symbol('kjs.hash.state')")

internal fun initNativeHash(receiver: dynamic) {
    val descriptor = js("({})")
    descriptor.value = NativeHashState()
    js("Object.defineProperty")(receiver, nativeHashState, descriptor)
}

// Native JS can insert two distinct objects that compare equal in Kotlin.
// containsAll alone could match both against one entry and violate symmetry
// (even producing equal maps with unequal hashes). Match multiplicities only
// when structural keys occur. Primitive-key collections need no extra table.
internal fun nativeSetEquals(self: Set<*>, other: Any?): Boolean {
    if (self === other) return true
    if (other !is Set<*> || self.size != other.size) return false
    val entries = self is HashMapEntrySet<*, *>
    for (item in other) {
        val key = if (entries && item is Map.Entry<*, *>) item.key else item
        if (NativeKeys.needsLookup(key)) {
            val counts = HashMap<Any?, Int>()
            for (e in self) counts[e] = (counts[e] ?: 0) + 1
            for (e in other) {
                val n = counts[e] ?: return false
                if (n == 1) counts.remove(e) else counts[e] = n - 1
            }
            return counts.isEmpty()
        }
        if (!self.contains(item)) return false
    }
    return true
}

// JS methods use SameValueZero and must never call a user's hashCode/equals.
// Kotlin checks exact identity first, then consults a lazy hash index for
// structural keys only. Values and iteration order live exclusively in JS.
internal class NativeKeys(private val receiver: dynamic) {
    private val buckets = js("Object.create(null)")
    var size = 0
        private set

    fun insert(key: Any?) {
        size++
        if (key === receiver || !needsLookup(key)) return
        val hash = key.hashCode()
        if (buckets[hash] == null) buckets[hash] = js("[]")
        buckets[hash].push(key)
    }

    fun erase(key: Any?) {
        size--
        if (key === receiver || !needsLookup(key)) return
        val hash = key.hashCode()
        val bucket = buckets[hash] ?: return
        val pos = bucket.indexOf(key).unsafeCast<Int>()
        if (pos >= 0) bucket.splice(pos, 1)
        if (bucket.length == 0) js("Reflect.deleteProperty")(buckets, hash)
    }

    fun find(key: Any?): Any? {
        val bucket = buckets[key.hashCode()] ?: return key
        val n = bucket.length.unsafeCast<Int>()
        for (i in 0 until n) {
            val current = bucket[i].unsafeCast<Any?>()
            if (current == key) return current
        }
        return key
    }

    companion object {
        fun needsLookup(key: Any?): Boolean =
            key != null && ((jsTypeOf(key) == "object" && jsTypeOf(key.asDynamic().equals) == "function") ||
                kotlin.js.isCallableReference(key))
    }
}

internal class NativeHashState {
    var revision = 0
        private set
    private var readOnly = false
    var index: NativeKeys? = null
        private set

    fun ensureMutable() {
        if (readOnly) throw UnsupportedOperationException()
    }

    fun seal() {
        ensureMutable()
        readOnly = true
    }

    fun checkRevision(expected: Int) {
        if (revision != expected) throw ConcurrentModificationException()
    }

    // The native mutators always invalidate on structural change. Kotlin
    // callers can update the previous index in O(1) after a successful write.
    fun changed() {
        revision++
        index = null
    }

    fun inserted(previous: NativeKeys?, key: Any?, size: Int) {
        if (previous != null && size == previous.size + 1) {
            previous.insert(key)
            index = previous
        }
    }

    fun erased(previous: NativeKeys?, key: Any?, size: Int) {
        if (previous != null && size == previous.size - 1) {
            previous.erase(key)
            index = previous
        }
    }

    fun <K> resolve(receiver: dynamic, key: K): K {
        if (key === receiver || !NativeKeys.needsLookup(key) || receiver.has(key).unsafeCast<Boolean>()) return key
        val existing = index
        if (existing != null && existing.size == receiver.size) {
            val match = existing.find(key)
            if (match === key || receiver.has(match).unsafeCast<Boolean>()) return match.unsafeCast<K>()
        }
        val keys = NativeKeys(receiver)
        val iterator = receiver.keys()
        while (true) {
            val item = iterator.next()
            if (item.done == true) break
            keys.insert(item.value)
        }
        index = keys
        return keys.find(key).unsafeCast<K>()
    }
}

internal class NativeHashIterator<K, E>(
    private val receiver: dynamic,
    private val project: (K) -> E,
    private val erase: (K) -> Unit
) : MutableIterator<E> {
    private val state = receiver[nativeHashState].unsafeCast<NativeHashState>()
    private val keys = receiver.keys()
    private var expected = state.revision
    private var size = receiver.size.unsafeCast<Int>()
    private var item: dynamic = null
    private var last: dynamic = null
    private var canRemove = false

    private fun validate() {
        state.checkRevision(expected)
        if (size != receiver.size) throw ConcurrentModificationException()
    }

    override fun hasNext(): Boolean {
        if (item == null) item = keys.next()
        return item.done != true
    }

    override fun next(): E {
        validate()
        if (!hasNext()) throw NoSuchElementException()
        last = item.value
        item = null
        canRemove = true
        return project(last)
    }

    override fun remove() {
        check(canRemove)
        validate()
        erase(last)
        canRemove = false
        expected = state.revision
        size--
    }
}

