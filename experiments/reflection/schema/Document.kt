@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package dev.kjs.reflection

// Choose this file instead of runtime/Runtime.kt for JSON-only output.
private fun generatedDocument(): String = error("Missing reflection metadata plugin")

@JsExport
val kModuleMetadata: String = generatedDocument()
