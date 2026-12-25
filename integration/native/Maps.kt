@file:OptIn(kotlin.js.ExperimentalJsCollectionsApi::class, kotlin.js.ExperimentalJsExport::class)

private data class BookKey(val id: Int) {
    override fun hashCode() = id and 7
}
private inline fun <reified T: Throwable> expectFailure(action: () -> Any?) {
    val failure = runCatching(action).exceptionOrNull()
    check(failure is T) { "Unexpected result: $failure" }
}

@JsExport fun makeMap(): dynamic = mutableMapOf<Any?, Any?>()
@JsExport fun makeSet(): dynamic = mutableSetOf<Any?>()
@JsExport fun makeKey(id: Int): dynamic = BookKey(id)
@JsExport fun mapFactories(): dynamic = arrayOf<dynamic>(
    HashMap<String, Int>(32, .75f), LinkedHashMap<String, Int>(128),
    hashMapOf("a" to 1), linkedMapOf("b" to 2), mutableMapOf("a" to 1, "b" to 2),
    stringMapOf("a" to 1), linkedStringMapOf("a" to 1), mapOf("a" to 1),
    mapOf("a" to 1, "b" to 2), listOf("a" to 1).toMap(), listOf(1).associateBy { "a" },
    emptyMap<String, Int>(), buildMap { put("a", 1) }
)
@JsExport fun setFactories(): dynamic = arrayOf<dynamic>(
    HashSet<String>(32, .75f), LinkedHashSet<String>(128), hashSetOf("a"),
    linkedSetOf("b"), mutableSetOf("a","b"), stringSetOf("a"), linkedStringSetOf("a"),
    setOf("a"), setOf("a","b"), sequenceOf("a","b").toSet(), listOf("a").toMutableSet(),
    emptySet<String>(), buildSet { add("a") }
)

private fun asMap(value: dynamic) = value.unsafeCast<MutableMap<Any?, Any?>>()
private fun asSet(value: dynamic) = value.unsafeCast<MutableSet<Any?>>()
@JsExport fun mapView(value: dynamic): dynamic = asMap(value).asJsMapView()
@JsExport fun readMapView(value: dynamic): dynamic = asMap(value).asJsReadonlyMapView()
@JsExport fun setView(value: dynamic): dynamic = asSet(value).asJsSetView()
@JsExport fun readSetView(value: dynamic): dynamic = asSet(value).asJsReadonlySetView()
@JsExport fun kotlinMap(value: Any): Boolean = value is Map<*, *> && value is MutableMap<*, *> && value is HashMap<*, *>
@JsExport fun kotlinSet(value: Any): Boolean = value is Set<*> && value is MutableSet<*> && value is HashSet<*>
@JsExport fun put(m: dynamic, k: dynamic, v: dynamic): dynamic = asMap(m).put(k,v)
@JsExport fun get(m: dynamic, k: dynamic): dynamic = asMap(m)[k]
@JsExport fun has(m: dynamic, k: dynamic): Boolean = asMap(m).containsKey(k)
@JsExport fun remove(m: dynamic, k: dynamic): dynamic = asMap(m).remove(k)
@JsExport fun clearMap(m: dynamic) = asMap(m).clear()
@JsExport fun clearSet(s: dynamic) = asSet(s).clear()
@JsExport fun add(s: dynamic, k: dynamic): Boolean = asSet(s).add(k)
@JsExport fun contains(s: dynamic, k: dynamic): Boolean = asSet(s).contains(k)
@JsExport fun drop(s: dynamic, k: dynamic): Boolean = asSet(s).remove(k)
@JsExport fun viaKeys(m: dynamic, k: dynamic): Boolean = asMap(m).keys.remove(k)
@JsExport fun viaValues(m: dynamic, v: dynamic): Boolean = asMap(m).values.remove(v)
@JsExport fun replaceFirst(m: dynamic, v: dynamic): dynamic = asMap(m).entries.first().setValue(v)
@JsExport fun mapKeys(m: dynamic): dynamic = asMap(m).keys.toTypedArray()
@JsExport fun mapValues(m: dynamic): dynamic = asMap(m).values.toTypedArray()
@JsExport fun setValues(s: dynamic): dynamic = asSet(s).toTypedArray()
@JsExport fun compareMaps(left: dynamic, right: dynamic): Boolean = asMap(left) == asMap(right)
@JsExport fun compareKeys(left: dynamic, right: dynamic): Boolean = asMap(left).keys == asMap(right).keys
@JsExport fun compareSets(left: dynamic, right: dynamic): Boolean = asSet(left) == asSet(right)
@JsExport fun mapHash(m: dynamic): Int = asMap(m).hashCode()
@JsExport fun setHash(s: dynamic): Int = asSet(s).hashCode()
@JsExport fun invalidate(m: dynamic, s: dynamic, edit: () -> Unit) {
    val entries = asMap(m).entries.iterator()
    val values = asSet(s).iterator()
    val entry = entries.next()
    val _ = values.next()
    edit()
    expectFailure<ConcurrentModificationException> { entry.setValue(99) }
    expectFailure<ConcurrentModificationException> { entries.next() }
    expectFailure<ConcurrentModificationException> { values.remove() }
}

@JsExport fun contracts() {
    expectFailure<IllegalArgumentException> { HashMap<Int, Int>(-1) }
    expectFailure<IllegalArgumentException> { HashSet<String>(-1) }
    expectFailure<IllegalArgumentException> { LinkedHashMap<Int, Int>(0, 0f) }
    expectFailure<IllegalArgumentException> { LinkedHashSet<String>(0, Float.NaN) }
    val k = BookKey(1)
    val other = BookKey(1)
    val m = hashMapOf(k to "one")
    val s = linkedSetOf(k)
    check(m[other] == "one" && m.put(other, "two") == "one")
    check(!s.add(other) && other in s && m.keys.single() === k && s.single() === k)
    check(m == mapOf(other to "two") && m.hashCode() == linkedMapOf(other to "two").hashCode())
    check(s == hashSetOf(other) && s.hashCode() == setOf(other).hashCode())
    for (i in 2..160) {
        m[BookKey(i)] = "key$i"
        check(s.add(BookKey(i)))
    }
    check(m.size == 160 && m[BookKey(97)] == "key97" && s.contains(BookKey(97)))
    val copy = LinkedHashMap(m)
    check(copy == m && HashSet(s) == s)
    for (i in 1..160) {
        check(m.remove(BookKey(i)) == if (i==1) "two" else "key$i")
        check(s.remove(BookKey(i)))
    }
    check(m.isEmpty() && s.isEmpty() && copy.size == 160)
    val table = linkedMapOf("a" to 1, "b" to 2, "c" to 2)
    val keys = table.keys
    val values = table.values
    val entries = table.entries
    check(keys === table.keys && entries === table.entries && values === table.values)
    val cursor = entries.iterator()
    expectFailure<IllegalStateException> { cursor.remove() }
    val entry = cursor.next()
    check(entry.setValue(5)==1 && table["a"]==5)
    table["a"]=6
    check(entry.value==6 && table.containsValue(6))
    check(cursor.hasNext())
    cursor.remove()
    expectFailure<IllegalStateException> { cursor.remove() }
    check(cursor.next().key=="b" && cursor.next().key=="c")
    expectFailure<NoSuchElementException> { cursor.next() }
    check(values.remove(2) && keys.single()=="c")
    check(entries.remove(mutableMapOf("c" to 2).entries.first()))
    check(table.isEmpty() && values.isEmpty())
    table.putAll(linkedMapOf("d" to 2,"e" to 3))
    check(table.toString()=="{d=2, e=3}" && keys.toList()==listOf("d","e"))
    expectFailure<UnsupportedOperationException> { keys.add("f") }
    expectFailure<UnsupportedOperationException> { values.add(3) }
    keys.clear()
    check(entries.isEmpty() && table.isEmpty())
    val group = linkedSetOf(1,2,3)
    val it = group.iterator()
    expectFailure<IllegalStateException> { it.remove() }
    check(it.next()==1 && it.hasNext())
    it.remove()
    check(it.next()==2)
    check(group.addAll(listOf(3,4,5)) && group.removeAll(setOf(3,5)) && group.retainAll(listOf(4)))
    check(group.toString()=="[4]" && !group.addAll(group))
    check(group.removeAll(group) && group.isEmpty())
    // Kotlin's collection operators must keep winning over JS extensions.
    val counters = hashMapOf("a" to 1,"b" to 2)
    val ids = hashSetOf("a","b")
    var sum = 0
    counters.forEach { (key,value) -> check(key in ids); sum += value }
    counters.forEach { sum += it.value }
    ids.forEach { sum += it.length }
    for ((key,value) in counters) { check(key in ids); sum += value }
    check(sum == 11)
    counters += "c" to 3
    ids += "c"
    check(counters.keys == ids && counters.getOrPut("a") { 999 } == 1)
    check(counters.getOrPut("new") { 9 } == 9)
    check(counters.filterValues { it > 3 } == mapOf("new" to 9))
    val names = listOf("a","b","b")
    check(names.distinct() == listOf("a","b"))
    check(names.groupingBy { it }.eachCount()["b"] == 2)
    check(names.groupBy { it }.getValue("b").size == 2)
    check((ids union setOf("c","d")) == setOf("a","b","c","d"))
    check(ids.intersect(setOf("c","d")) == setOf("c"))
    check(ids.subtract(setOf("a","b")) == setOf("c"))
    val frozen = buildMap { put("a",1) }.unsafeCast<MutableMap<String,Int>>()
    expectFailure<UnsupportedOperationException> { frozen["b"] = 2 }
    expectFailure<UnsupportedOperationException> { frozen.entries.single().setValue(2) }
    expectFailure<UnsupportedOperationException> { frozen.keys.remove("a") }
    val locked = buildSet { add("a") }.unsafeCast<MutableSet<String>>()
    expectFailure<UnsupportedOperationException> { locked.remove("a") }
    expectFailure<UnsupportedOperationException> { locked.clear() }
    val words = mutableMapOf("__proto__" to 1,"constructor" to 2,"toString" to 3)
    check(words.keys.joinToString() == "__proto__, constructor, toString")
    val recursion = hashMapOf<String,Any>()
    recursion["self"] = recursion
    check(recursion.toString() == "{self=(this Map)}")
    val recursiveSet = hashSetOf<Any>()
    recursiveSet.add(recursiveSet)
    check(recursiveSet.toString() == "[(this Collection)]")
}

