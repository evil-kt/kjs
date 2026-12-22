package sample

import dev.kjs.jsinfer
import dev.kjs.JsView

fun invalid(flag: Boolean) {
    val wide = user()
    val wrong = record("age" to 3)
    val narrow = record("name" to "Bob")
    val fail: @JsView("{ name: string }") jsinfer = wrong
    var v = narrow
    v = wrong
    consume(wrong)
    consume(record("name" to 42))
    wide.email
    wide.meta.rank = "four"
    val badRead: String = identity(wide).meta.rank
    choose(wide, narrow, flag).meta
    (if (flag) wide else narrow).meta
}
