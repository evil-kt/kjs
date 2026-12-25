@file:OptIn(kotlin.js.ExperimentalJsCollectionsApi::class, kotlin.js.ExperimentalJsExport::class)

import kotlin.js.collections.JsArray

// Probe the unmodified compiler. Reuse the stock algorithms only for this
// experiment. The production implementation must also track structural edits.
class NativeArrayList<E> : JsArray<E>(), MutableList<E>, RandomAccess {
    override val size: Int get() = asDynamic().length
    override fun get(index: Int): E = asDynamic()[index]
    override fun set(index: Int, element: E): E {
        val old = get(index)
        asDynamic()[index] = element
        return old
    }
    override fun add(element: E): Boolean {
        asDynamic().push(element)
        return true
    }
    override fun add(index: Int, element: E) { asDynamic().splice(index, 0, element) }
    override fun removeAt(index: Int): E = asDynamic().splice(index, 1)[0]
    override fun clear() { asDynamic().length = 0 }
    override fun asJsArrayView(): JsArray<E> = this

    private val operations get() = object : AbstractMutableList<E>() {
        override val size get() = this@NativeArrayList.size
        override fun get(index: Int) = this@NativeArrayList[index]
        override fun add(index: Int, element: E) = this@NativeArrayList.add(index, element)
        override fun removeAt(index: Int) = this@NativeArrayList.removeAt(index)
        override fun set(index: Int, element: E) = this@NativeArrayList.set(index, element)
    }
    override fun contains(element: E) = indexOf(element) >= 0
    override fun isEmpty() = size == 0
    override fun containsAll(elements: Collection<E>) = operations.containsAll(elements)
    override fun addAll(elements: Collection<E>) = operations.addAll(elements)
    override fun addAll(index: Int, elements: Collection<E>) = operations.addAll(index, elements)
    override fun remove(element: E) = operations.remove(element)
    override fun removeAll(elements: Collection<E>) = operations.removeAll(elements)
    override fun retainAll(elements: Collection<E>) = operations.retainAll(elements)
    override fun subList(fromIndex: Int, toIndex: Int) = operations.subList(fromIndex, toIndex)
    override fun iterator() = operations.iterator()
    override fun listIterator() = operations.listIterator()
    override fun listIterator(index: Int) = operations.listIterator(index)
    override fun indexOf(element: E) = operations.indexOf(element)
    override fun lastIndexOf(element: E) = operations.lastIndexOf(element)
}

@JsExport fun sample(): dynamic = NativeArrayList<String>().apply { add("entry") }
@JsExport fun inspect(value: Any): String = listOf(
    value is NativeArrayList<*>, value is MutableList<*>, value is List<*>,
    value is RandomAccess, value is Array<*>
).joinToString(",")
@JsExport fun mutate(value: Any) {
    val list = value.unsafeCast<MutableList<String>>()
    check(list.indexOf("entry") == 0 && list[1] == "push")
    check(list.asJsArrayView() === value)
    list.clear()
    list.add("new")
}
