@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package types

import dev.kjs.JsSignature
import dev.kjs.jsinfer
import dev.kjs.npm.vue.computed
import dev.kjs.npm.vue.ref
import dev.kjs.npm.vue.unref
import dev.kjs.npm.vue.watch
import dev.kjs.tables.*

// Renaming this constructor has no effect on its inferred fields.
@JsSignature("""
    <const Entries extends readonly (readonly [string, unknown])[]>
    (...entries: Entries): { [Pair in Entries[number] as Pair[0]]: Pair[1] }
""")
fun record(vararg entries: Pair<dynamic, dynamic>): jsinfer {
    val result = js("Object.create(null)")
    for ((key, value) in entries) result[key] = value
    return result
}

@JsSignature("<T, K extends keyof T>(x: T, k: K): T[K]")
fun propertyOf(x: dynamic, k: String): jsinfer = x[k]

@JsSignature("(item: { name: string; address: { town: string; zip?: string } }): string")
fun annotatedTown(item: dynamic): jsinfer = item.address.town

@JsExport
fun records(): dynamic {
    val user = record(
        "name" to "Ada",
        "address" to record("town" to "Paris"),
        "meta" to record("rank" to 3)
    )
    val copy = echo(user)
    copy.meta.rank += 1
    val rank: Int = read(copy.meta, "rank")
    val same: Int = propertyOf(user.meta, "rank")
    val summary = pick(user, arrayOf("name", "address"))
    val title: String = describe(summary)
    val town: String = annotatedTown(summary)
    check(town == "Paris")
    val badge: Boolean = label("save").onSave
    val frozen = freeze(summary)
    val caption: String = select(arrayOf("id", "name")) { book -> book.name + book.id.toInt() }
    val total: Double = sum(1.0, 2.0, 3.0)
    return record("user" to user, "copy" to copy, "title" to title, "badge" to badge,
        "rank" to rank, "same" to same, "caption" to caption, "name" to frozen.name, "total" to total)
}

@JsExport
fun nested(): String {
    val root = app()
    val name: String = root.child.child.name
    return root.greet(name, "ok")
}

@JsExport
fun mixedRows(): String {
    val saved = record("name" to "Bob")
    val rows = arrayOf(record("name" to "Ada", "age" to 22), saved)
    val name: String = rows[0].name
    rows[1].name = "Grace"
    val entry = entries()[0]
    val person = matchEntry(entry, "person")
    val age: Double = if (person != null) person.age else -1.0
    return "$name/${saved.name}/${age.toInt()}"
}

@JsExport
fun reactiveRows(): dynamic {
    val row = record("name" to "Ada", "age" to 3)
    val state = ref(row)
    val next = record("name" to "Amy", "age" to 8)
    val table = record("state" to state, "rows" to arrayOf(row, next))
    val edit: () -> Unit = {
        state.value.age += 1
        table.state.value.name = "Grace"
    }
    val replace: () -> Unit = { state.value = next }
    val current: () -> Int = { unref(table.state).age }
    val first: () -> String = { table.rows[0].name }
    return record("table" to table, "edit" to edit, "replace" to replace,
        "current" to current, "first" to first)
}

@JsExport
fun reactive(): dynamic {
    val state = ref("first")
    val alias = echo(state)
    alias.value = "Ada"
    val title = computed { state.value.uppercase() }
    val caption: String = title.value
    val initial: String = unref(state)
    val result = js("({})")
    result.state = state
    result.title = title
    result.initial = initial + "/" + caption
    result.stop = watch(title) { next, previous ->
        result.change = previous.lowercase() + " -> " + next.lowercase()
    }
    return result
}
