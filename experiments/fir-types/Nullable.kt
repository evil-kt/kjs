@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package sample

@JsExport
fun nullable(flag: Boolean): String {
    val u = if (flag) user() else null
    val text: String? = u?.name
    if (u == null) return "empty"
    val n: Int = u.meta.rank
    return text + "/" + n
}
