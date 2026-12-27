package dev.kjs.query

internal val iterationNames = mapOf("iterable" to "JsIterable", "iterator" to "JsIterator",
    "iterableIterator" to "JsIterableIterator")
internal val TsType.isIteratorProtocol get() = kind=="asyncIterable" || kind in iterationNames
internal val TsType.isContainer get() = isPromise || isIteratorProtocol
internal fun TsType.iterationItem(expected: String): TsType? = when {
    kind==expected || (kind=="iterableIterator" && expected in iterationNames) -> only
    expected=="iterable" && (isArray || kind=="jsSet" || kind=="readonlySet") -> parts.first()
    expected=="iterable" && kind=="list" && parts.isNotEmpty() -> union(parts)
    expected=="iterable" && kind in setOf("string","text") -> TsType("string")
    else -> null
}
internal val TsType.isPromise get() = kind=="promise" || kind=="promiseLike"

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

internal val concreteCollections = setOf("kotlin.collections.HashMap","kotlin.collections.LinkedHashMap",
    "kotlin.collections.HashSet","kotlin.collections.LinkedHashSet")
internal val collectionInterfaces = setOf("kotlin.collections.Map","kotlin.collections.MutableMap",
    "kotlin.collections.Set","kotlin.collections.MutableSet")
internal val jsClasses = mapOf(
    "jsMap" to "kotlin.js.collections.JsMap", "readonlyMap" to "kotlin.js.collections.JsReadonlyMap",
    "jsSet" to "kotlin.js.collections.JsSet", "readonlySet" to "kotlin.js.collections.JsReadonlySet"
)

internal fun collectionKind(name: String, projected: Boolean = false): String {
    val writable = !name.contains(".JsReadonly") && (name !in collectionInterfaces || name.contains(".Mutable"))
    return (if (writable && !projected) "js" else "readonly") + if (name.endsWith("Map")) "Map" else "Set"
}

internal val TsType.isHashCollection get() = kind in jsClasses
internal val TsType.mutableHash get() = kind=="jsMap" || kind=="jsSet"

// For writes into an outer Map (or a var on a Kotlin object) a plain JS
// collection lacks the Kotlin members required by an inner collection.
internal fun TsType.acceptsCollectionOrigin(actual: TsType): Boolean = when {
    text.isEmpty() || text==actual.text -> true
    actual.text.isEmpty() -> false
    text in collectionInterfaces -> true
    else -> text.endsWith(".HashMap") && actual.text.endsWith(".LinkedHashMap") ||
        text.endsWith(".HashSet") && actual.text.endsWith(".LinkedHashSet")
}
internal fun TsType.collectionName(): String = jsClasses.getValue(kind).substringAfterLast('.').removePrefix("Js")

internal fun TsType.collectionClass(): String {
    if (text.isEmpty()) return jsClasses.getValue(kind)
    require((text in concreteCollections || text in collectionInterfaces) && text.endsWith(if (kind.endsWith("Map")) "Map" else "Set"))
    return text
}
