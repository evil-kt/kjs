package books

import `components/Records.vue`.default as Records
import com.IceCreamQAQ.KVUE.vdom.RenderFun
import com.IceCreamQAQ.KVUE.kvui.text

internal fun shelfRows(book: Book, album: Album) = RenderFun {
    val books = arrayListOf(fromBook(book))
    val albums = arrayListOf(fromAlbum(album))
    val grid = identity(Records)
    grid(rows = books, rowKey = "title", onSelect = { text(it.title) }, slotCell = { cell ->
        RenderFun { text(cell.item.title) }
    })
    grid(rows = albums, rowKey = "title", onSelect = { music -> text(music.title) }, slotCell = { slot ->
        RenderFun { text(slot.item.title) }
    })
}
