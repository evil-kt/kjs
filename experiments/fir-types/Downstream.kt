@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package other
import sample.user
import sample.annotated
fun infer(): Int = user().meta.rank
fun explicit(): String = annotated().name

@JsExport
fun linked(): String {
    val row = user()
    row.meta.rank = infer() + 1
    return explicit() + "/" + row.meta.rank
}
