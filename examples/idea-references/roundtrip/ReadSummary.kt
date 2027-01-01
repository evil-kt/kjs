package books

import local.summary.summarize as selectBook

internal fun readSummary(book: Book): String {
    val summary = selectBook(book)
    return summary.title
}

internal fun readInline(book: Book): String = selectBook(book).title

// Same names and shape, different declaration and call target.
private class Other(val title: String)
private fun unrelated(other: Other): String {
    fun selectBook(input: Other): Other = input
    return selectBook(other).title
}
