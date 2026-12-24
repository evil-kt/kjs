@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package example.lookup

import dev.kjs.JsSignature
import dev.kjs.jsinfer

// Only consumers call this function. Its type rule must survive without an example call.
@JsSignature("<T, K extends keyof T>(value: T, key: K): T[K]")
@JsExport
fun field(value: dynamic, key: String): jsinfer = value[key]

@JsSignature("(value: { name: string; meta: { rank: number } }): string")
@JsExport
fun describe(value: dynamic): jsinfer = value.name

@JsSignature("<T>(rank: T): Readonly<{ code: string; meta: { rank: T }; note?: string }>")
@JsExport
fun badge(rank: dynamic): jsinfer {
    val result = js("({ code: 'KJS', meta: {} })")
    result.meta.rank = rank
    return result
}

// Same function name and nested shape as the other package, different outer fields.
@JsExport
fun preset() = badge(7)

@JsExport
fun isEntry(value: Any): Boolean = value is Pair<*, *>

@JsExport
fun entryRank(value: Pair<String, Int>): Int = value.second
