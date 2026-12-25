@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import local.catalog.Book
import local.catalog.Catalog
import local.catalog.addToShelf
import local.catalog.archive
import local.catalog.books
import local.catalog.byShelf
import local.catalog.featured
import local.catalog.requireBook

@JsExport fun pageCounts() = mutableMapOf("kt" to 120.0)
@JsExport fun labels() = mutableSetOf("kotlin")
@JsExport fun defaults() = mapOf("kt" to "Kotlin")
@JsExport fun languages() = setOf("kotlin", "javascript")

@JsExport
fun readingList(): Catalog<Book> {
    val counts = pageCounts()
    val tags = labels()
    addToShelf(counts, tags)
    check(counts["js"] == 90.0 && "javascript" in tags)

    val catalog = books()
    val current = requireBook(catalog, "kt")
    val title: String = current.title
    check(title == "Kotlin" && "kotlin" in featured)
    check(byShelf()["languages"]!!.has("kotlin"))

    catalog["js"] = archive["js"]!!
    for ((id, book) in catalog) {
        book.title = book.title.substringBefore(" (") + " (${counts.getValue(id).toInt()})"
    }
    return catalog
}

