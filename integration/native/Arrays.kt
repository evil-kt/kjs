@file:OptIn(kotlin.js.ExperimentalJsCollectionsApi::class, kotlin.js.ExperimentalJsExport::class)

private data class Row(val id: Int)
private fun <T> identity(value: T): T = value
private inline fun <reified E: Throwable> fails(block: () -> Any?) {
    val error = runCatching(block).exceptionOrNull()
    check(error is E) { "Unexpected result: $error" }
}

@JsExport fun rows(): dynamic = arrayListOf(Row(1))
@JsExport fun emptyRows(): dynamic = ArrayList<Int>(100)

// Drive the real Kotlin entry points from a deterministic JS array model.
@JsExport fun mutate(rows: dynamic, action: String, i: Int, count: Int, value: Int): Int {
    val items = rows.unsafeCast<ArrayList<Int>>()
    when (action) {
        "insert" -> items.add(i, value)
        "set" -> return items.set(i, value)
        "remove" -> return items.removeAt(i)
        "drop" -> items.subList(i, i + count).clear()
        "batch" -> items.addAll(i, listOf(value, value + 1, value + 2))
        "cursorAdd" -> {
            val cursor = items.listIterator(i)
            cursor.add(value)
            return cursor.previous()
        }
        "removeValue" -> return if (items.remove(value)) 1 else 0
        "self" -> items.addAll(i, items)
        "clear" -> items.clear()
        "viewAdd" -> items.subList(i, i + count).add(0, value)
        "reverse" -> items.reverse()
        "sort" -> items.sort()
        "cursorRemove" -> {
            val cursor = items.listIterator(i)
            val result = cursor.next()
            cursor.remove()
            return result
        }
        "removeAll" -> items.removeAll(setOf(value, value + 1))
        "indexOf" -> return items.indexOf(value)
        else -> error("Unknown operation $action")
    }
    return items.size
}

@JsExport fun verifyRows(rows: dynamic) {
    val items = rows.unsafeCast<ArrayList<Int>>()
    val copy = items.toList()
    check(copy == items && items == copy && items.hashCode() == copy.hashCode())
    check(items.toString() == items.joinToString(", ", "[", "]"))
    check(items.iterator().asSequence().toList() == items)
}

@JsExport fun row(): dynamic = Row(1)
@JsExport fun frozen(): dynamic = buildList { add(1) }
@JsExport fun strings(): dynamic = mutableListOf("first")
@JsExport fun isList(v: Any) = v is List<*>
@JsExport fun isMutable(v: Any) = v is MutableList<*>
@JsExport fun isConcrete(v: Any) = v is ArrayList<*>
@JsExport fun isRandom(v: Any) = v is RandomAccess
@JsExport fun isArrayType(v: Any) = v is Array<*>
@JsExport fun generic(v: Any): Any = identity(v)
@JsExport fun increment(value: Int): Int = value + 1
@JsExport fun view(v: dynamic): dynamic = v.unsafeCast<MutableList<String>>().asJsArrayView()
@JsExport fun read(v: dynamic, i: Int): dynamic = v.unsafeCast<List<String>>()[i]
@JsExport fun size(v: dynamic) = v.unsafeCast<List<String>>().size
@JsExport fun append(v: dynamic, text: String) = v.unsafeCast<MutableList<String>>().add(text)
@JsExport fun replace(v: dynamic, text: String) = v.unsafeCast<MutableList<String>>().set(0, text)
@JsExport fun clearRows(v: dynamic) { v.unsafeCast<MutableList<String>>().clear() }
@JsExport fun equivalent(v: dynamic): Boolean {
    val list = v.unsafeCast<MutableList<Row>>()
    return Row(1) in list && list.indexOf(Row(1)) == 0 && list.lastIndexOf(Row(1)) == 0 &&
        list == listOf(Row(1)) && list.hashCode() == listOf(Row(1)).hashCode()
}

@JsExport fun contracts() {
    fails<IllegalArgumentException> { ArrayList<Int>(-1) }
    val a = ArrayList<Int>(100)
    a.ensureCapacity(1000)
    a.trimToSize()
    check(a.isEmpty() && a.size == 0)
    fails<IndexOutOfBoundsException> { a[0] }
    fails<IndexOutOfBoundsException> { a[-1] = 5 }
    fails<IndexOutOfBoundsException> { a.removeAt(0) }
    fails<IndexOutOfBoundsException> { a.add(1, 42) }
    fails<IndexOutOfBoundsException> { a.addAll(-1, emptyList()) }
    check(!a.addAll(emptyList()))
    check(a.add(1))
    check(a.set(0, 3) == 1)
    a.add(0, 2)
    check(a.addAll(0, listOf(1)) && a.containsAll(listOf(1, 2, 3)))
    val b = ArrayList(a)
    check(b !== a && a == b)
    check(a.addAll(1, a) && a == listOf(1, 1, 2, 3, 2, 3))
    check(a.removeAll(listOf(3)) && a.retainAll(listOf(1)))
    check(a.remove(1) && !a.remove(7) && a.removeAt(0) == 1)
    check(a.isEmpty())
    a.addAll(b)
    val copy = a.toTypedArray()
    check(isArrayType(copy) && !isList(copy) && copy.contentEquals(arrayOf(1, 2, 3)))
    val view = a.subList(1, 3)
    val nested = view.subList(0, 1)
    nested.add(20)
    check(view == listOf(2, 20, 3) && a == listOf(1, 2, 20, 3))
    a[1] = 12
    check(nested.removeAt(0) == 12)
    nested.clear()
    check(view == listOf(3) && a == listOf(1, 3))
    check(copy[1] == 2)
    fails<IllegalArgumentException> { a.subList(2, 1) }
    fails<IndexOutOfBoundsException> { a.listIterator(3) }
    val cursor = a.listIterator(1)
    fails<IllegalStateException> { cursor.remove() }
    check(cursor.previousIndex() == 0 && cursor.previous() == 1)
    cursor.set(0)
    cursor.add(-1)
    check(cursor.nextIndex() == 1 && cursor.next() == 0)
    cursor.remove()
    check(cursor.next() == 3 && a == listOf(-1, 3))
    fails<NoSuchElementException> { cursor.next() }
    fails<ConcurrentModificationException> { view.size }
    val stale = a.iterator()
    a.clear()
    fails<ConcurrentModificationException> { stale.next() }
    check(b.toString() == "[1, 2, 3]" && listOf(b).toString() == "[[1, 2, 3]]")
    for (l in listOf(buildList { add(1) }, buildList<Int> {})) {
        fails<UnsupportedOperationException> { (l as MutableList<Int>).add(3) }
    }
    check(listOf(arrayListOf<Int>(), mutableListOf(), arrayListOf(3), mutableListOf(3, 4), b.toMutableList())
        .all { it is ArrayList<*> && it.asJsArrayView() === it })
    check(!isConcrete(emptyList<Int>()))
    val doubles = arrayListOf(-0.0, Double.NaN)
    check(doubles.indexOf(0.0) == -1 && doubles.indexOf(Double.NaN) == 1)
}
