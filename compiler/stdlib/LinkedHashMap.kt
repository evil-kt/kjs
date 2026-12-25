/*
 * Copyright 2010-2026 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Modified for kjs. JS Map preserves insertion order. Apache License, Version 2.0.
 */
package kotlin.collections

public actual open class LinkedHashMap<K, V> : HashMap<K, V>, MutableMap<K, V> {
    public actual constructor() : super()
    public actual constructor(initialCapacity: Int) : super(initialCapacity)
    public actual constructor(initialCapacity: Int, loadFactor: Float) : super(initialCapacity, loadFactor)
    public actual constructor(original: Map<out K, V>) : super(original)

    @PublishedApi
    internal fun build(): Map<K, V> {
        state.seal()
        return this
    }
}

public fun <V> linkedStringMapOf(vararg pairs: Pair<String, V>): LinkedHashMap<String, V> =
    LinkedHashMap<String, V>().apply { putAll(pairs) }

