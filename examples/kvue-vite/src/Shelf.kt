package shelf

import com.IceCreamQAQ.KVUE.Component
import com.IceCreamQAQ.KVUE.annotation.VueComponent
import com.IceCreamQAQ.KVUE.kvui.*
import com.IceCreamQAQ.KVUE.vdom.RenderFun
import dev.kjs.tables.findBook
import dev.kjs.tables.reading
import dev.kjs.tables.select

internal val filters = arrayOf("全部", "在读", "想读", "已读完")

@VueComponent
class Shelf : Component() {
    private val books: Array<String> = select(arrayOf("key")) { book -> book.key }
    private var pages by ref(books.associateWith { reading(it).current() })
    private var keyword by ref("")
    private var filter by ref("全部")
    private var editing by ref("")

    private fun status(key: String): String = when (pages.getValue(key)) {
        0.0 -> "想读"
        findBook(key).pages -> "已读完"
        else -> "在读"
    }

    private val results by computed {
        books.filter { key ->
            val book = findBook(key)
            val text: String = book.title + " " + book.author + " " + book.subtitle
            (filter == "全部" || status(key) == filter) && text.contains(keyword.trim(), ignoreCase = true)
        }
    }

    private fun save(key: String, page: Int) {
        reading(key).save(page.toDouble())
        pages = pages + (key to page.toDouble())
        editing = ""
    }

    override val body = RenderFun {
        main(className = "shelf") {
            ShelfHeader()
            div(className = "title-row") {
                h1("我的书架")
                div(className = "search") {
                    input(vModel = keyword, type = "search", placeholder = "搜索书名或作者",
                        attributes = mapOf("aria-label" to "搜索书名或作者"))
                }
            }
            ShelfFilters(
                selected = filter,
                tabs = filters,
                counts = filters.map { tab -> books.count { tab == "全部" || status(it) == tab } }.toTypedArray(),
                onChanged = { filter = it; editing = "" }
            )
            div(className = "grid") {
                for (key in results) {
                    BookCard(key = key, bookKey = key, page = pages.getValue(key),
                        state = status(key), editing = editing == key,
                        onEdit = { editing = key }, onSaved = { save(key, it) }, onCancelled = { editing = "" })
                }
            }
            if (results.isEmpty()) {
                div(className = "empty") {
                    h2("没有找到图书")
                    button("查看全部", onClick = { filter = "全部"; keyword = "" })
                }
            }
            footer { text("拾页  /  KVUE   ·   Kotlin/JS   ·   Vite") }
        }
    }
}
