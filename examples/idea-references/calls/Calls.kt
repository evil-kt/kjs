package books

// All TS imports live in CallHelpers.kt. The two projections have identical fields.
internal fun calls(book: Book, album: Album, flag: Boolean): String {
    val a = fromBook(book)
    val b = fromAlbum(album)
    val custom = chooseView(right = a, left = fromBook(book), flag = flag)
    val first = custom.title
    val other = chooseView(b, fromAlbum(album), flag).title
    val second = a.let { it.title }
    val third = b.let { item -> item.title }
    val returned = a.let { b }
    val fourth = returned.title
    val fifth = a.run { this.title }
    val implicit = a.run { title }
    val result = run { val copy = a; identity(copy) }
    val sixth = result.title
    val alsoResult = a.also { value ->
        println(value.title)
        println(b.title)
    }
    val seventh = alsoResult.title
    var slot = a
    val saved = slot
    run {
        slot = fromBook(book)
        val inside = slot.title
        println(inside)
    }
    val eighth = slot.title
    val ninth = saved.title
    val update = { slot = fromBook(book) }
    update()
    val tenth = slot.title
    return first + other + second + third + fourth + fifth + implicit + sixth + seventh + eighth + ninth + tenth
}
