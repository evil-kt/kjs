/*
 * Copyright 2010-2026 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Modified for kjs. JS Set preserves insertion order. Apache License, Version 2.0.
 */
package kotlin.collections

public actual open class LinkedHashSet<E> : HashSet<E>, MutableSet<E> {
    public actual constructor() : super()
    public actual constructor(initialCapacity: Int) : super(initialCapacity)
    public actual constructor(initialCapacity: Int, loadFactor: Float) : super(initialCapacity, loadFactor)
    public actual constructor(elements: Collection<E>) : super(elements)

    @PublishedApi
    internal fun build(): Set<E> {
        state.seal()
        return this
    }
}

public fun linkedStringSetOf(vararg elements: String): LinkedHashSet<String> =
    LinkedHashSet<String>().apply { addAll(elements) }

