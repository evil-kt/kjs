package sample
import dev.kjs.jsinfer
import dev.kjs.JsView
fun ro(obj: @JsView("{ readonly name: string }") jsinfer) {
    obj.name = "no"
    consume(obj)
}
fun acceptsNames(rows: List<@JsView("{ name: string }") jsinfer>) {}
fun negatives(flag: Boolean) {
    val bad = record("id" to 1)
    val x: @JsView("{ name: string }") jsinfer = bad
    val wrong = bounded(bad)
    acceptsNames(listOf(bad))
    val no = if (flag) user() else null
    consume(no)
    val lost: String = no.name
    val safe: String? = no?.name
    var expected = listOf(record("name" to "expected"))
    expected = listOf(bad)
    val good = listOf(user())[0].meta.rank
    val wrongMember: String = good
}
