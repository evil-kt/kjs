package dev.kjs.query

import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName

internal val promiseId = ClassId.topLevel(FqName("kotlin.js.Promise"))
internal val thenableId = ClassId.topLevel(FqName("kotlin.js.JsPromiseLike"))
internal val asyncIterableId = ClassId.topLevel(FqName("kotlin.js.JsAsyncIterable"))
internal val iterationTypes = mapOf("iterable" to "JsIterable", "iterator" to "JsIterator",
    "iterableIterator" to "JsIterableIterator").mapValues { ClassId.topLevel(FqName("kotlin.js."+it.value)) }
internal val TsType.isIteratorProtocol get() = kind=="asyncIterable" || kind in iterationTypes
internal val TsType.isContainer get() = isPromise || isIteratorProtocol
internal fun TsType.iterationItem(expected: String): TsType? = when {
    kind==expected || (kind=="iterableIterator" && expected in iterationTypes) -> only
    expected=="iterable" && (isArray || kind=="jsSet" || kind=="readonlySet") -> parts.first()
    expected=="iterable" && kind=="list" && parts.isNotEmpty() -> union(parts)
    expected=="iterable" && kind in setOf("string","text") -> TsType("string")
    else -> null
}
internal val TsType.isPromise get() = kind=="promise" || kind=="promiseLike"
internal val suspendCallableName = Regex("""kotlin\.(?:coroutines\.SuspendFunction|reflect\.KSuspendFunction)\d+""")
internal val referenceName = Regex("""kotlin\.reflect\.KFunction\d+""")
internal fun TsType.containerClass() = when (kind) {
    "promise" -> promiseId
    "promiseLike" -> thenableId
    "asyncIterable" -> asyncIterableId
    else -> iterationTypes.getValue(kind)
}

// TypeScript's Awaited<T> is distributive and follows the actual thenable.
// Do not infer a fulfillment type from an arbitrary user method named then.
internal fun TsType.awaited(rows: Map<String,TsType>, depth: Int=0): TsType {
    if (depth>32) unsupported("Awaited depth budget")
    return when {
        isPromise -> only.awaited(rows,depth+1)
        kind=="union" || kind=="nullable" -> union(members.map { it.awaited(rows,depth+1) })
        kind=="input" || kind=="slot" -> unsupported("unknown thenable")
        else -> {
            val row = when (surface.kind) {
                "shape" -> rows[surface.text] ?: unsupported("unresolved thenable")
                "record" -> surface
                "kotlin" -> parts.firstOrNull()
                else -> null
            }
            if (row?.parts?.any { it.text=="then" }==true) unsupported("structural thenable")
            this
        }
    }
}
