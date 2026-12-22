package shelf

import com.IceCreamQAQ.KVUE.Component
import com.IceCreamQAQ.KVUE.annotation.VueComponent
import com.IceCreamQAQ.KVUE.kvui.*
import com.IceCreamQAQ.KVUE.vdom.RenderFun

@VueComponent
class ShelfHeader : Component() {
    override val body = RenderFun {
        div(className = "mast") {
            div(className = "brand") {
                span(className = "mark")
                strong("拾页")
            }
            span("私人阅读空间", className = "caption")
        }
    }
}
