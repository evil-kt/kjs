package shelf

import com.IceCreamQAQ.KVUE.Component
import com.IceCreamQAQ.KVUE.annotation.*
import com.IceCreamQAQ.KVUE.kvui.*
import com.IceCreamQAQ.KVUE.vdom.RenderFun

@VueComponent
class ShelfFilters : Component() {
    @Prop(required = true) private val selected: String by property()
    @Prop(required = true) private val tabs: Array<String> by property()
    @Prop(required = true) private val counts: Array<Int> by property()
    @Emit private val changed: (String) -> Unit by event()

    override val body = RenderFun {
        div(className = "filters") {
            for ((i, tab) in tabs.withIndex()) {
                button(className = if (selected == tab) "tab selected" else "tab",
                    attributes = mapOf("aria-pressed" to (selected == tab).toString()),
                    onClick = { changed(tab) }) {
                    text(tab)
                    span(counts[i].toString())
                }
            }
        }
    }
}
