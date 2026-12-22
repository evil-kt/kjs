package shelf

import com.IceCreamQAQ.KVUE.Component
import com.IceCreamQAQ.KVUE.annotation.*
import com.IceCreamQAQ.KVUE.kvui.*
import com.IceCreamQAQ.KVUE.vdom.RenderFun
import dev.kjs.npm.vue.capitalize

@VueComponent
class BookCover : Component() {
    @Prop(required = true) private val title: String by property()
    @Prop(required = true) private val subtitle: String by property()

    override val body = RenderFun {
        div(className = "stage") {
            div(className = "cover") {
                strong(title)
                span(subtitle.split(" ").joinToString(" ") { capitalize(it) })
            }
        }
    }
}
