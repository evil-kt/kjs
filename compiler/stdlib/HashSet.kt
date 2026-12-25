/*
 * Copyright 2010-2026 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Modified for kjs. JS Set storage for the Kotlin HashSet actual.
 * Licensed under the Apache License, Version 2.0 (see LICENSE).
 */
@file:OptIn(kotlin.js.ExperimentalJsCollectionsApi::class, kotlin.js.ExperimentalJsExport::class)

package kotlin.collections

import kotlin.js.collections.JsReadonlySet
import kotlin.js.collections.JsSet

public actual open class HashSet<E> public actual constructor() : JsSet<E>(), MutableSet<E> {
    internal val state: NativeHashState get() = asDynamic()[nativeHashState]

    init { initNativeHash(this) }

    public actual constructor(initialCapacity: Int) : this() {
        require(initialCapacity >= 0) { "Negative initial capacity: $initialCapacity" }
    }
    public actual constructor(initialCapacity: Int, loadFactor: Float) : this(initialCapacity) {
        require(loadFactor > 0) { "Non-positive load factor: $loadFactor" }
    }
    public actual constructor(elements: Collection<E>) : this() {
        val _ = addAll(elements)
    }

    actual override val size: Int get() = asDynamic().size
    actual override fun isEmpty(): Boolean = size == 0
    actual override fun contains(element: E): Boolean = asDynamic().has(state.resolve(this, element))
    actual override fun containsAll(elements: Collection<E>): Boolean = elements.all { it in this }

    @JsName("add")
    internal fun jsAdd(element: E): HashSet<E> {
        state.ensureMutable()
        val n = size
        js("Set.prototype.add").call(this, element)
        if (size != n) state.changed()
        return this
    }

    @JsName("delete")
    internal fun jsDelete(element: E): Boolean {
        state.ensureMutable()
        if (!js("Set.prototype.delete").call(this, element).unsafeCast<Boolean>()) return false
        state.changed()
        return true
    }

    @JsName("clear")
    internal fun jsClear() {
        state.ensureMutable()
        if (size != 0) {
            js("Set.prototype.clear").call(this)
            state.changed()
        }
    }

    @IgnorableReturnValue
    actual override fun add(element: E): Boolean {
        state.ensureMutable()
        if (contains(element)) return false
        val previous = state.index
        jsAdd(element)
        state.inserted(previous, element, size)
        return true
    }

    @IgnorableReturnValue
    actual override fun remove(element: E): Boolean {
        val resolved = state.resolve(this, element)
        val previous = state.index
        if (!jsDelete(resolved)) return false
        state.erased(previous, resolved, size)
        return true
    }

    @IgnorableReturnValue
    actual override fun addAll(elements: Collection<E>): Boolean {
        state.ensureMutable()
        var changed = false
        for (element in elements) if (add(element)) changed = true
        return changed
    }

    @IgnorableReturnValue
    actual override fun removeAll(elements: Collection<E>): Boolean {
        state.ensureMutable()
        return (this as MutableIterable<E>).removeAll { it in elements }
    }

    @IgnorableReturnValue
    actual override fun retainAll(elements: Collection<E>): Boolean {
        state.ensureMutable()
        return (this as MutableIterable<E>).removeAll { it !in elements }
    }

    actual override fun clear() = jsClear()
    actual override fun iterator(): MutableIterator<E> =
        NativeHashIterator<E, E>(this, { it }, { remove(it) })

    override fun equals(other: Any?): Boolean = nativeSetEquals(this, other)
    override fun hashCode(): Int = AbstractSet.unorderedHashCode(this)
    override fun toString(): String = joinToString(", ", "[", "]") {
        if (it === this) "(this Collection)" else it.toString()
    }

    @ExperimentalJsExport
    @ExperimentalJsCollectionsApi
    @SinceKotlin("2.0")
    override fun asJsSetView(): JsSet<E> = this

    @ExperimentalJsExport
    @ExperimentalJsCollectionsApi
    @SinceKotlin("2.0")
    override fun asJsReadonlySetView(): JsReadonlySet<E> = this
}

public fun stringSetOf(vararg elements: String): HashSet<String> =
    HashSet<String>().apply { addAll(elements) }

