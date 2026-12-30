package books

import npm.vue.computed as derived
import npm.vue.ref as box
import npm.vue.reactive as observe
import npm.vue.unref

private fun <T> headOf(items: List<T>): T = items.first()

internal fun containers(book: Book, album: Album): String {
    val a = fromBook(book)
    val b = fromAlbum(album)
    val books = listOf(a, identity(a))
    val albums = listOf(b)
    val first = books.first().title
    val indexed = books[0].title
    val viaGeneric = headOf(books).title
    val keptBooks = books.filter { it.title.isNotEmpty() }
    val filtered = keptBooks.last().title
    val mapped = books.map { item -> identity(item) }.first().title
    val kept = books.map { item -> item.title }.last()
    val state = box(a)
    val current = state.value.title
    val selected = derived { state.value }
    val titleText = selected.value.title
    val other = box(b)
    val song = other.value.title
    val songByGeneric = headOf(albums).title
    val proxy = observe(a)
    val field = proxy.title
    val last = albums.first().title
    val direct = unref(state).title
    return first + viaGeneric + indexed + filtered + mapped + kept + current + titleText + field + direct + song + last + songByGeneric
}
