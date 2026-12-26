@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package dev.kjs.stdlib

// Link the same exported layout on producer and consumer. Public collection
// signatures change the names of JS view methods even on internal calls.
@Suppress("UNUSED_PARAMETER")
@JsExport
fun __kjsStdlibPairLayout(
    pair: Pair<String, Int>,
    list: MutableList<String>, set: MutableSet<String>, map: MutableMap<String, String>,
    readList: List<String>, readSet: Set<String>, readMap: Map<String, String>
): Pair<String, Int> = pair
