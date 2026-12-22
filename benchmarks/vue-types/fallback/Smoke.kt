@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package measure

import dev.kjs.JsSignature
import dev.kjs.jsinfer
import dev.kjs.npm.vue.*

// The driver inserts the example's @JsSignature constructor here.
// EXAMPLE_FACTORY

@JsExport
fun probe_smoke(): dynamic {
    val app = createApp(record("name" to "Audit"))
    val version: String = app.version
    val tree = h("div", "hello")
    val child = createVNode("div")
    val flag: Double = tree.patchFlag
    val text = createTextVNode("hello")
    val copy = cloneVNode(text)
    val items = getTransitionRawChildren(arrayOf(text))
    val size: Int = items.size
    val scope = getCurrentScope()
    val active: Boolean? = scope?.active
    val result = js("({ key: 0, click: 0 })")
    result.keyed = withKeys({ -> result.key++; Unit }, arrayOf("enter"))
    result.modified = withModifiers({ -> result.click++; Unit }, arrayOf("stop"))
    result.next = nextTick()
    result.version = version
    result.tree = tree
    result.child = child
    result.flag = flag
    result.text = text
    result.copy = copy
    result.size = size
    result.active = active
    result.scope = scope
    return result
}
