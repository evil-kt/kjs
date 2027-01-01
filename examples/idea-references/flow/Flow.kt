package books

import local.summary.summarize as selectBook
import local.flow.albumView
import local.flow.bookView
import local.flow.forward

internal fun origins(book: Book, album: Album, flag: Boolean, choice: Int): String {
    val initial = identity(keep(selectBook(book)))
    val generic = initial.title
    val throughTs = forward(initial).title
    val selected = if (flag) initial else bookView(book)
    val conditional = selected.title
    val chosen = when (choice) {
        1 -> keep(selected)
        2 -> { val tmp = selectBook(book); identity(tmp) }
        else -> bookView(book)
    }
    val alternative = chosen.title

    var other = albumView(album)
    val before = other.title
    var current = initial
    current = identity(chosen)
    val copied = current
    val after = current.title
    current = bookView(book)
    other = keep(albumView(album))
    val saved = copied.title
    val reset = other.title

    if (flag) current = selectBook(book) else current = bookView(book)
    val assigned = current.title
    when (choice) {
        0 -> other = albumView(album)
        else -> other = keep(albumView(album))
    }
    val albumOnly = other.title
    return generic + throughTs + conditional + alternative + before + after + saved + reset + assigned + albumOnly
}

internal fun earlyReturn(book: Book, album: Album, flag: Boolean): String {
    var live = selectBook(book)
    if (flag) {
        val rejected = albumView(album)
        return rejected.title
    }
    live = bookView(book)
    return identity(live).title
}
