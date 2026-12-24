@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package dev.kjs.stdlib

// Link this stub into both sides so that Pair always uses the exported
// field layout. The stub is not on the frontend path or in the JS entry.
@JsExport
fun __kjsStdlibPairLayout(pair: Pair<String, Int>): Pair<String, Int> = pair
