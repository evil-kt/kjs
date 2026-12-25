package demo

import dev.kjs.JsIgnore
import dev.kjs.JsSignature
import dev.kjs.jsObject
import dev.kjs.jsinfer
import local.catalog.create
import local.catalog.rename
import local.catalog.first

class Book(var title: String)

@JsIgnore fun decorate(title: String) = "《$title》"

fun current(title: String): Book {
    val original: Book = create(title)
    val updated: Book = rename(original, decorate(title))
    check(original === updated)
    return updated
}

fun summary(title: String) = jsObject(
    "title" to current(title).title,
    "meta" to jsObject("language" to first(sequenceOf("Kotlin", "TS").asJsIterable()))
)

fun titles(): JsIterable<String> = sequenceOf("海风来信", "林间图鉴").asJsIterable()

@JsSignature("""
    {
        (row: {id: number}): {value: number}
        (row: {title: string}): {value: string}
    }
""")
fun readField(row: dynamic): jsinfer =
    js("({value: row.id == null ? row.title : row.id})")
