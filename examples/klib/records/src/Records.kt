@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package example.records

import dev.kjs.JsSignature
import dev.kjs.jsinfer

@JsSignature("""
    <const Entries extends readonly (readonly [string, unknown])[]>
    (...entries: Entries): { [Pair in Entries[number] as Pair[0]]: Pair[1] }
""")
@JsExport
fun record(vararg entries: Pair<dynamic, dynamic>): jsinfer {
    val result = js("Object.create(null)")
    for ((key, value) in entries) result[key] = value
    return result
}

// The inferred return type, including the nested Kotlin Int, is part of this KLIB.
@JsExport
fun preset() = record("name" to "Ada", "meta" to record("rank" to 3))

// A real Kotlin object crossing the ESM boundary, unlike a plain JS record.
@JsExport
fun entry(name: String, rank: Int): Pair<String, Int> = name to rank
