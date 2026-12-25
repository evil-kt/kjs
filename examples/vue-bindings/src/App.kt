@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package cards

import com.IceCreamQAQ.KVUE.Component
import com.IceCreamQAQ.KVUE.annotation.VueComponent
import com.IceCreamQAQ.KVUE.kvui.*
import com.IceCreamQAQ.KVUE.vdom.RenderFun
import `components/BookCard.vue`.default as BookCard
import local.catalog.findBook

private fun <T> identity(value: T): T = value
private class Holder<T>(val value: T)
fun getCard() = BookCard

@VueComponent
class Shelf : Component() {
    private var selected by ref("海风来信")

    override val body = RenderFun {
        val card = BookCard
        val holder = Holder(identity(card))

        main(className = "shelf") {
            span("拾页　/　私人阅读空间", className = "eyebrow")
            h1("今日书选")
            div(className = "books") {
                BookCard(book = findBook(1.0), onSelect = { book -> selected = book.title })
                holder.value(book = findBook(2.0), disabled = false, onSelect = { book -> selected = book.title })
                getCard()(onSelect = { book -> selected = book.title }, book = findBook(3.0))
            }
            p("正在阅读　《" + selected + "》", className = "selection")
        }
    }
}

@JsExport fun bookshelf(): dynamic = ShelfVue.definition.vue
