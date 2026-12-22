@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package sample.web

import kotlinx.browser.document
import sample.message

@JsExport
fun heading(): String = message(document.title)
