package books

internal fun higher(book: Book, other: Book, album: Album): String {
    val a = fromBook(book)
    val b = fromAlbum(album)
    var current = a
    val read = { current }
    val shared = { current.title }
    val copy = remember(current)
    val later = postpone(read)
    val wrapped = wrap(wrap(read))
    val first = read().title
    val once = shared()
    val change = { current = fromBook(other) }
    change()
    val second = read.invoke().title
    val again = shared()
    val passed = invokeNow(read).title
    val alternate = invokeNow { b }.title
    val mapped = forwardMap(a) { value -> identity(value) }.title
    val another = mapValue(input = b, mapper = { it }).title
    val saved = copy().title
    val delayed = later().title
    val nested = wrapped().title
    val twiceRead = twice(read).title
    current = a
    invokeNow(change)
    val changed = current.title
    val otherRead = { b }
    val music = postpone(otherRead)
    val last = music().title
    return first + once + second + again + passed + alternate + mapped + another +
        saved + delayed + nested + twiceRead + changed + last
}
