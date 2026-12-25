@file:OptIn(kotlin.js.ExperimentalJsExport::class)

data class Row(val id: Int, var title: String)

@JsExport fun rows(): Any = arrayListOf(Row(1, "first"))
@JsExport fun edit(rows: Any, step: String) {
    val list = rows.unsafeCast<MutableList<Row>>()
    when (step) {
        "field" -> list[0].title = "edited"
        "append" -> list.add(Row(2,"added"))
        "replace" -> list[0] = Row(3,"replaced")
        "clear" -> list.clear()
        "refill" -> list.add(Row(4,"again"))
    }
}
