@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package shelf

@JsExport
fun percentage(page: Double, total: Double): Int =
    if (total > 0) (page / total * 100).toInt().coerceIn(0, 100) else 0
