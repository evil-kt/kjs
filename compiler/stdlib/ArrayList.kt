/*
 * Copyright 2010-2026 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Modified for kjs. This replacement for jsMain/kotlin/collections/ArrayList.kt
 * uses a JS Array subclass for storage. Licensed under Apache 2.0 (see LICENSE).
 */
@file:JsFileName("ArrayListJs")
@file:OptIn(kotlin.js.ExperimentalJsCollectionsApi::class, kotlin.js.ExperimentalJsExport::class)

package kotlin.collections

import kotlin.js.collections.JsArray
import kotlin.js.collections.JsReadonlyArray

/** The Kotlin API and the native Array prototype operate on the same elements. */
public actual open class ArrayList<E> internal constructor(initial: Array<Any?>) :
    JsArray<E>(), MutableList<E>, RandomAccess {

    private companion object {
        private val revision = js("Symbol('kjs.list.revision')")
        init {
            // Native map, slice and splice must allocate ordinary Arrays. The
            // Kotlin capacity constructor is a hint, never a JS length.
            val ctor = ArrayList::class.js.asDynamic()
            js("Object.defineProperty")(ctor, js("Symbol.species"), js("({value: Array})"))
        }
    }

    protected var modCount: Int
        get() = asDynamic()[revision]
        set(value) { asDynamic()[revision] = value }

    init {
        modCount = 0
        for (i in initial.indices) asDynamic()[i] = initial[i]
    }

    public actual constructor() : this(emptyArray())
    public actual constructor(initialCapacity: Int) : this() {
        require(initialCapacity >= 0) { "Negative initial capacity: $initialCapacity" }
    }
    public actual constructor(elements: Collection<E>) : this(elements.toTypedArray<Any?>())

    @PublishedApi
    internal fun build(): List<E> {
        checkIsMutable()
        js("Object.freeze")(this)
        return this
    }

    internal fun checkIsMutable() {
        if (js("Object.isFrozen")(this).unsafeCast<Boolean>()) throw UnsupportedOperationException()
    }

    public actual fun trimToSize() {}
    public actual fun ensureCapacity(minCapacity: Int) {}

    actual override val size: Int get() = asDynamic().length
    actual override fun isEmpty(): Boolean = size == 0

    actual override fun get(index: Int): E {
        AbstractList.checkElementIndex(index, size)
        return asDynamic()[index]
    }

    @IgnorableReturnValue
    actual override fun set(index: Int, element: E): E {
        checkIsMutable()
        AbstractList.checkElementIndex(index, size)
        val old = asDynamic()[index]
        asDynamic()[index] = element
        return old
    }

    @IgnorableReturnValue
    actual override fun add(element: E): Boolean {
        checkIsMutable()
        asDynamic().push(element)
        modCount++
        return true
    }

    actual override fun add(index: Int, element: E) {
        checkIsMutable()
        AbstractList.checkPositionIndex(index, size)
        asDynamic().splice(index, 0, element)
        modCount++
    }

    @IgnorableReturnValue
    actual override fun addAll(elements: Collection<E>): Boolean = addAll(size, elements)

    @IgnorableReturnValue
    actual override fun addAll(index: Int, elements: Collection<E>): Boolean {
        checkIsMutable()
        AbstractList.checkPositionIndex(index, size)
        if (elements.isEmpty()) return false
        // A view of this list may be the source. Snapshot before moving the
        // suffix, and avoid JS apply/spread limits on large collections.
        val values = elements.toTypedArray<Any?>()
        val n = size
        for (i in n - 1 downTo index) asDynamic()[i + values.size] = asDynamic()[i]
        for (i in values.indices) asDynamic()[index + i] = values[i]
        modCount++
        return true
    }

    @IgnorableReturnValue
    actual override fun removeAt(index: Int): E {
        checkIsMutable()
        AbstractList.checkElementIndex(index, size)
        val removed = if (index == lastIndex) asDynamic().pop() else asDynamic().splice(index, 1)[0]
        modCount++
        return removed
    }

    @IgnorableReturnValue
    actual override fun remove(element: E): Boolean {
        checkIsMutable()
        val index = indexOf(element)
        if (index < 0) return false
        val _ = removeAt(index)
        return true
    }

    @IgnorableReturnValue
    actual override fun removeAll(elements: Collection<E>): Boolean {
        checkIsMutable()
        return removeAll { it in elements }
    }

    @IgnorableReturnValue
    actual override fun retainAll(elements: Collection<E>): Boolean {
        checkIsMutable()
        return removeAll { it !in elements }
    }

    protected open fun removeRange(fromIndex: Int, toIndex: Int) {
        checkIsMutable()
        AbstractList.checkRangeIndexes(fromIndex, toIndex, size)
        asDynamic().splice(fromIndex, toIndex - fromIndex)
        modCount++
    }

    actual override fun clear() {
        checkIsMutable()
        asDynamic().length = 0
        modCount++
    }

    actual override fun contains(element: E): Boolean = indexOf(element) >= 0
    actual override fun containsAll(elements: Collection<E>): Boolean = elements.all { it in this }
    actual override fun indexOf(element: E): Int {
        for (i in indices) if (get(i) == element) return i
        return -1
    }

    actual override fun lastIndexOf(element: E): Int {
        for (i in lastIndex downTo 0) if (get(i) == element) return i
        return -1
    }

    override fun equals(other: Any?): Boolean =
        this === other || other is List<*> && AbstractList.orderedEquals(this, other)
    override fun hashCode(): Int = AbstractList.orderedHashCode(this)
    override fun toString(): String = joinToString(", ", "[", "]") {
        if (it === this) "(this Collection)" else it.toString()
    }

    @JsName("toArray")
    internal fun toArray(): Array<Any?> = asDynamic().slice()

    @ExperimentalJsExport
    @ExperimentalJsCollectionsApi
    @SinceKotlin("2.0")
    override fun asJsArrayView(): JsArray<E> = this

    @ExperimentalJsExport
    @ExperimentalJsCollectionsApi
    @SinceKotlin("2.0")
    override fun asJsReadonlyArrayView(): JsReadonlyArray<E> = this

    actual override fun iterator(): MutableIterator<E> = listIterator()
    actual override fun listIterator(): MutableListIterator<E> = listIterator(0)
    actual override fun listIterator(index: Int): MutableListIterator<E> = Cursor(this, index)
    actual override fun subList(fromIndex: Int, toIndex: Int): MutableList<E> = View(this, fromIndex, toIndex)

    private inner class Cursor(private val list: MutableList<E>, private var position: Int) : MutableListIterator<E> {
        private var expected = modCount
        private var last = -1

        init { AbstractList.checkPositionIndex(position, list.size) }
        private fun validate() {
            if (expected != modCount) throw ConcurrentModificationException()
        }
        override fun hasNext(): Boolean = position < list.size
        override fun hasPrevious(): Boolean = position > 0
        override fun nextIndex(): Int = position
        override fun previousIndex(): Int = position - 1
        override fun next(): E {
            validate()
            if (!hasNext()) throw NoSuchElementException()
            last = position++
            return list[last]
        }
        override fun previous(): E {
            validate()
            if (!hasPrevious()) throw NoSuchElementException()
            last = --position
            return list[last]
        }
        override fun add(element: E) {
            validate()
            list.add(position, element)
            position++
            last = -1
            expected = modCount
        }
        override fun remove() {
            check(last >= 0)
            validate()
            val _ = list.removeAt(last)
            position = last
            last = -1
            expected = modCount
        }
        override fun set(element: E) {
            check(last >= 0)
            validate()
            list[last] = element
        }
    }

    private inner class View(
        private val parent: MutableList<E>, private val offset: Int, end: Int
    ) : AbstractMutableList<E>(), RandomAccess {
        private var length = end - offset
        init {
            AbstractList.checkRangeIndexes(offset, end, parent.size)
            modCount = this@ArrayList.modCount
        }
        override val size: Int get() {
            if (modCount != this@ArrayList.modCount) throw ConcurrentModificationException()
            return length
        }
        override fun get(index: Int): E {
            AbstractList.checkElementIndex(index, size)
            return parent[offset + index]
        }
        override fun set(index: Int, element: E): E {
            AbstractList.checkElementIndex(index, size)
            return parent.set(offset + index, element)
        }
        override fun add(index: Int, element: E) {
            AbstractList.checkPositionIndex(index, size)
            parent.add(offset + index, element)
            length++
            modCount = this@ArrayList.modCount
        }
        override fun removeAt(index: Int): E {
            AbstractList.checkElementIndex(index, size)
            val result = parent.removeAt(offset + index)
            length--
            modCount = this@ArrayList.modCount
            return result
        }
        override fun iterator(): MutableIterator<E> = listIterator()
        override fun listIterator(index: Int): MutableListIterator<E> = Cursor(this, index)
        override fun subList(fromIndex: Int, toIndex: Int): MutableList<E> = View(this, fromIndex, toIndex)
        override fun checkIsMutable() = this@ArrayList.checkIsMutable()
    }
}
