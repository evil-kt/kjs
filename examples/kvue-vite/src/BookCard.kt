package shelf

import com.IceCreamQAQ.KVUE.Component
import com.IceCreamQAQ.KVUE.annotation.*
import com.IceCreamQAQ.KVUE.kvui.*
import com.IceCreamQAQ.KVUE.vdom.RenderFun
import com.IceCreamQAQ.KVUE.vdom.knode.style
import dev.kjs.tables.findBook
import dev.kjs.tables.reading

@VueComponent
class BookCard : Component() {
    @Prop(required = true) private val bookKey: String by property()
    @Prop(required = true) private val page: Double by property()
    @Prop(required = true) private val state: String by property()
    @Prop(required = true) private val editing: Boolean by property()
    @Emit private val edit: () -> Unit by event()
    @Emit private val saved: (Int) -> Unit by event()
    @Emit private val cancelled: () -> Unit by event()

    override val body = RenderFun {
        val book = findBook(bookKey)
        val total = book.pages.toInt()
        val progress = reading(bookKey).progress(page)
        article(className = "card $bookKey") {
            BookCover(title = book.title, subtitle = book.subtitle)
            div(className = "details") {
                div(className = "row") {
                    h2(book.title)
                    span(state, className = "badge state" + filters.indexOf(state))
                }
                p(book.author, className = "author")
                if (editing) {
                    ProgressEditor(bookKey = bookKey, page = page.toInt(), total = total,
                        onSaved = { saved(it) }, onCancelled = { cancelled() })
                } else {
                    div(className = "track") {
                        div(className = "fill").style { this["width"] = progress }
                    }
                    div(className = "row progress") {
                        span("${page.toInt()} / $total 页 · $progress")
                        button(if (page == 0.0) "开始阅读" else "记录进度", onClick = { edit() })
                    }
                }
            }
        }
    }
}
