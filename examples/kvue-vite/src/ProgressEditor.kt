package shelf

import com.IceCreamQAQ.KVUE.Component
import com.IceCreamQAQ.KVUE.annotation.*
import com.IceCreamQAQ.KVUE.kvui.*
import com.IceCreamQAQ.KVUE.vdom.RenderFun

@VueComponent
class ProgressEditor : Component() {
    @Prop(required = true) private val bookKey: String by property()
    @Prop(required = true) private val page: Int by property()
    @Prop(required = true) private val total: Int by property()
    @Emit private val saved: (Int) -> Unit by event()
    @Emit private val cancelled: () -> Unit by event()

    // Unsaved text belongs to this instance. Reloading a sibling must keep it.
    private var draft by ref(page.toString())

    override val body = RenderFun {
        val value = draft.toIntOrNull()
        val valid = value != null && value in 0..total
        div {
            div(className = "edit") {
                label("当前页", htmlFor = "page-$bookKey")
                input(id = "page-$bookKey", vModel = draft,
                    attributes = mapOf("inputmode" to "numeric"))
                button("保存", disabled = !valid, onClick = { if (valid) saved(value) })
                button("取消", className = "quiet", onClick = { cancelled() })
            }
            span(if (valid) "全书 $total 页" else "请输入 0 到 $total 的整数", className = "hint")
        }
    }
}
