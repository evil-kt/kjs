package books

import local.labels.decorate

class Book(val title: String, val pages: Int) {
    val caption: String get() = decorate(title)
    @JsName("code") val inventoryId: String get() = "BK-$pages"
}

class Album(val title: String)

fun current(): Book = Book("海风来信", 256)
