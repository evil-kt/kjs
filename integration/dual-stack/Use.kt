@file:OptIn(ExperimentalJsExport::class)
package consumer

import interoperability.*
import kotlin.coroutines.*

@JsExport
fun verify(): String {
    val books = library()
    val first = firstOf(books)
    val another: Any = book("Third")
    check(another is Book)
    check(isItem<Book>(first) && !isItem<Book>("Book"))
    check(first === books[0])
    val task: suspend () -> String = { delayedTitle(first) }
    var text: String? = null
    task.startCoroutine(Continuation(EmptyCoroutineContext) { text = it.getOrThrow() })
    check(LibraryState === LibraryState)
    return listOf(first.label("A:"), books.last().title, another.title, firstOf(listOf(42)),
        checkNotNull(text), LibraryState.instance).joinToString("/")
}
