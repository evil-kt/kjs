@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package books

@JsExport fun summary(book: Book) = book.caption
