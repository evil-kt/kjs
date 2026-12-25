@file:OptIn(kotlin.js.ExperimentalJsExport::class, kotlin.js.ExperimentalJsCollectionsApi::class)

package shelf

import local.store.default as BookStore
import local.store.Store
import local.store.Book as JsBook
import local.store.BookSummary
import local.store.Page
import local.store.Author
import local.store.same
import local.store.through

data class Book(val id: Int, var title: String)

private fun <T> identity(value: T) = value
private fun matches(value: Any) = value is BookStore
private fun genericMatch(value: Any) = value is Store<*>

fun pageTitle(page: Page<JsBook>): String = page.current.title
fun authorName(page: Page<Author>): String = page.items[0].name
fun preview(book: BookSummary): String = book.title

@JsExport
fun edit(book: JsBook): JsBook {
    book.title = book.title.uppercase()
    return book
}

@JsExport
fun demo(): dynamic {
    val books = arrayListOf(Book(1, "Kotlin"), Book(2, "JavaScript"))
    val store = BookStore(books)
    val first = store.find(1.0)
    val title: String = first.title
    check(title == "Kotlin" && preview(first) == title)
    check(same(first, books[0]))
    store.rename(1.0, "TS")
    check(books[0].title == "TS")
    first.title = "FIR"
    check(books[0].title == "FIR")
    val js: JsBook = books[0]
    val constructor = identity(Store)
    val typed: Store<JsBook> = constructor<JsBook>(js)
    val byKey: String = typed.get("title")
    val byFactory: String = Store.create(js).get("title")
    check(byKey == "FIR" && byKey == byFactory)
    check(matches(store) && genericMatch(typed) && !genericMatch(store))

    val any: Any = books
    val list: List<Book> = books
    val held = books.asJsArrayView()
    check(same(held, any) && same(list, books) && same(through(identity(books)), books))
    books.add(Book(3, "Kotlin/JS"))
    books.clear()
    books.add(Book(4, "kjs"))
    check(same(store.find(4.0), books.single()))
    return books
}
