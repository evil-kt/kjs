@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package consumer

import demo.Book
import demo.Counter
import dev.kjs.reflection.kModuleMetadata
import dev.kjs.reflection.reflected

// A second compilation sees only a KLIB. It has no plugin, registry source
// or copy of the declarations from Models.kt.
@JsExport
fun fromKotlin(): String {
    val book = checkNotNull(Book::class.reflected())
    check(book.isData)
    check("copies" in book.declaredProperties)
    check("format(kotlin.Int)" in book.declaredFunctions)
    val item = book.newInstance("Guide")
    check(item::class == Book::class && item.copies == 2)
    book.set(item, "copies", 9)
    check(book.get(item, "copies") == item.copies)
    check(book.call(item, "label", "Kotlin") == "Kotlin:Guide:9!")
    check(kModuleMetadata.nameOf(item) == book.qualifiedName)
    val counter = checkNotNull(Counter::class.reflected())
    val c = counter.newInstance(4)
    check(counter.call(c,"increment",2) == 6)
    check(String::class.reflected() == null)
    return book.qualifiedName + "/" + item.title + "/" + item.copies + "/" + c.n
}
