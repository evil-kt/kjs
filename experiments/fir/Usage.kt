@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import demo.api.field

@JsExport
fun view() = if (field("active")) {
    field("name").uppercase() + field("id").toInt()
} else {
    "inactive"
}
