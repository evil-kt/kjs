@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package types

import dev.kjs.npm.vue.*
import dev.kjs.npm.vue.reactive as observe

data class Reader(val name: String, var visits: Int, var active: Boolean, val nick: String?) {
    fun label() = "$name/$visits"
}
data class Volume(val author: Reader, val editors: Array<Reader>, val other: Reader?, val tags: Array<String>)

@JsExport
fun dataClassViews(): String {
    val original = Reader("Ada", 2, true, null)
    val book = Volume(original, arrayOf(original), null, arrayOf("js","ts"))
    val library: Volume = observe(book)
    val currentBook: Volume = ref(book).value
    val label = computed { currentBook.author.label() }
    check(label.value == "Ada/2")
    library.editors[0].visits++
    check(label.value == "Ada/3" && currentBook.other == null && library.tags[1] == "ts")
    val cell = ref(original)
    val view: Reader = cell.value
    check(view.visits == 3)
    val current: Reader = unref(cell)
    val state: Reader = observe(original)
    state.active = false
    val summary = computed { cell.value }
    val previous: Reader = summary.value
    val stop = watch(cell) { next, old ->
        val first: Reader = next
        val second: Reader = old
        check(first.name != second.name)
    }
    cell.value = Reader("Bob", 8, true, "B")
    stop()
    check(!original.active && original.visits == 3)
    return current.name + "/" + previous.visits + "/" + summary.value.name
}

@JsExport
fun genericViews(): dynamic {
    var slot = ref(record("count" to 1, "title" to "A"))
    slot = ref(record("count" to 2, "title" to "B"))
    val row = record("count" to 3, "title" to "C")
    slot = ref(row)
    slot.value = record("count" to 4, "title" to "D")
    check(slot.value.count == 4 && slot.value.title == "D")
    val acceptsBoth = ref(record("n" to ref(1)))
    acceptsBoth.value = record("n" to ref(2))
    check(acceptsBoth.value.n == 2)
    acceptsBoth.value = record("n" to 3)
    check(acceptsBoth.value.n == 3)
    val count = ref(2)
    check(ref(count) === count)
    val existing = shallowRef(count)
    val fromExisting: Int = existing.value
    check(existing === count && fromExisting == 2)
    val plain = record("value" to 3)
    val unboxed: Int = unref(record("count" to 3)).count
    check(!isRef(plain) && unboxed == 3)
    check(ref(plain).value.value == 3)
    val getter = toRef { count.value.toString() }
    val simple: String = unref(getter)
    check(simple == "2")

    val title = ref("before")
    val raw = record("count" to count, "child" to record("title" to title), "items" to arrayOf(count))
    val deep = observe(raw)
    val shallow = shallowReactive(raw)
    val n: Int = deep.count
    val item: Int = deep.items[0].value
    val direct: Int = shallow.count.value
    val wrapped: Int = ref(raw).value.count
    val kept: Int = shallowRef(raw).value.count.value
    check(listOf(n, item, direct, wrapped, kept).all { it == 2 })

    val get: () -> String = { deep.count.toString() }
    val set: (Int) -> Unit = { deep.count = it }
    val edit = computed(record("get" to get, "set" to set))
    val label: String = edit.value
    check(label == "2")
    val total = computed { deep.count + 1 }
    val previousTotal: Int = unref(total)
    check(previousTotal == 3)
    val log = arrayOf<Int>()
    val stop = watch(total, { next, old ->
        val current: Int = next
        val previous: Int? = old
        log.asDynamic().push(current + (previous ?: 0))
    }, record("immediate" to true))
    val strings = arrayOf<String>()
    val stopGetter = watch(get) { current, previous ->
        val text: String = previous + " -> " + current
        strings.asDynamic().push(text)
    }
    val stopCleanup = watch(total) { current, previous, cleanup ->
        val delta: Int = current - previous
        cleanup { log.asDynamic().push(-delta) }
    }
    val stopEffect = watchEffect { val active: Int = unref(count) }
    val change: () -> Unit = {
        edit.value = 7
        deep.child.title = "after"
        val first: Int = toValue(count)
        val second: String = toValue(get)
        val key: Int = toRef(deep, "count").value
        val refs = toRefs(deep)
        val readonly: Int = readonly(deep).count
        check(first == 7 && second == "7" && key == 7 && refs.count.value == 7 && readonly == 7)
        check(title.value == "after" && total.value == 8)
    }
    val dispose: () -> Unit = { stop(); stopGetter(); stopCleanup(); stopEffect() }
    return record("change" to change, "dispose" to dispose, "total" to total, "count" to count,
        "log" to log, "strings" to strings)
}
