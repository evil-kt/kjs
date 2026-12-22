@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package demo

import com.IceCreamQAQ.KVUE.Component
import com.IceCreamQAQ.KVUE.annotation.VueComponent
import com.IceCreamQAQ.KVUE.kvui.*
import com.IceCreamQAQ.KVUE.vdom.RenderFun
import dev.kjs.npm.vue.capitalize
import dev.kjs.tables.formatter
import dev.kjs.tables.select

@VueComponent
class Directory : Component() {
    private var search by ref("")

    // K2 receives the two selected fields before resolving this lambda.
    // The TS method uses its original JS receiver. capitalize comes from npm.
    private val members: Array<String> = select("users", arrayOf("id", "name")) { user ->
        val badge = formatter("#").label(user.id.toInt().toString())
        val name: String = user.name
        capitalize(name) + " " + badge
    }
    private val visible: List<String> by computed {
        members.filter { it.contains(search.trim(), ignoreCase = true) }
    }

    override val body = RenderFun {
        div(className = "directory") {
            div(className = "heading") {
                h1("成员名录")
                span("${visible.size} / ${members.size}", className = "count")
            }
            label("搜索成员", htmlFor = "search")
            div(className = "controls") {
                input(id = "search", vModel = search, placeholder = "输入姓名或编号")
                button("清空", type = "button", disabled = search.isEmpty(), onClick = { search = "" })
            }
            ul {
                for (member in visible) {
                    li(key = member) {
                        span(member.take(1), className = "avatar")
                        strong(member.substringBeforeLast(" "))
                        span(member.substringAfterLast(" "), className = "number")
                    }
                }
            }
            if (visible.isEmpty()) p("没有匹配的成员", className = "empty")
        }
    }
}

@JsExport
fun directory(): dynamic = DirectoryVue.definition.vue
