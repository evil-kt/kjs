package books

import local.flow.bookView
import local.flow.albumView

internal fun fromBook(book: Book) = bookView(book)
internal fun fromAlbum(album: Album) = albumView(album)

internal fun <T> chooseView(left: T, right: T, flag: Boolean): T {
    val saved = identity(left)
    return if (flag) saved else keep(right)
}
