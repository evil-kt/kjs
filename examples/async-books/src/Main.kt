@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import kotlin.js.Promise
import local.catalog.*

@JsExport
suspend fun findBook(id: Double): Book? =
    if (id == 0.0) null else fetchBook(id).await()

@JsExport
suspend fun visitBook(id: Double, visit: suspend (Book) -> Unit) {
    visit(fetchBook(id).await())
}

@JsExport
suspend fun titles(): String {
    val first = fetchBook(1.0)
    val second = fetchBook(2.0)
    val title: String = first.await().title
    return title + " & " + second.await().title
}

@JsExport
suspend fun <T> echo(value: T): T = value

private suspend fun save(book: Book): String {
    val author = fetchBook(book.id).await().author.name
    return book.title + " by " + author
}

// catalog.notify awaits the handlers. Only suppress this warning for that host.
@JsExport
@Suppress("KJS_IGNORED_PROMISE")
suspend fun listen(): Array<String> {
    val events = mutableListOf<String>()
    val savedHandler: suspend (Book) -> String = { book -> save(book).also { events.add(it) } }
    val log: (Book) -> Unit = { events.add(it.title) }
    onBook(savedHandler)
    onBook(log)
    try {
        notify(fetchBook(1.0).await()).await()
        offBook(savedHandler)
        notify(fetchBook(2.0).await()).await()
    } finally {
        offBook(savedHandler)
        offBook(log)
    }
    return events.toTypedArray()
}

@JsExport
fun saveAll(): Array<Promise<String>> = mapBooks { save(it) }
