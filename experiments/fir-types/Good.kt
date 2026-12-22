@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package sample

import dev.kjs.jsinfer
import dev.kjs.JsView
fun label(item: @JsView("{ name: string }") jsinfer): String = item.name

@JsExport
fun run(flag: Boolean): String {
    val wide = identity(user())
    val narrow = record("name" to "Bob")
    val picked = choose(wide, narrow, flag)
    val merged = if (flag) wide else narrow
    var target = narrow
    target = wide
    consume(wide)
    val rank: Int = field(wide.meta, "rank")
    wide.meta.rank = rank + 1
    val name: String = picked.name
    val fromList: Int = listOf(wide)[0].meta.rank
    check(bounded(wide).meta.rank == fromList)
    val other = record("name" to 42)
    val number: Int = other.name
    check(number == 42)
    return name + "/" + merged.name + "/" + target.name + "/" + label(wide) + "/" + wide.meta.rank
}
