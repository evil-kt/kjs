package dev.evilkt.kmr.type

/** The remaining receivers are invocation arguments. Both ::top and instance::field have none. */
data class PropertyReferenceType(
    val receivers: List<KType>,
    val value: KType,
    val writable: Boolean
)

/** Decode a resolved Kotlin property type. Never infer write access from the target's var alone. */
fun KType.propertyReferenceType(): PropertyReferenceType? {
    if (this !is ClassType) return null
    val arity = arguments.size - 1
    if (arity !in 0..2) return null
    val mutable = when (classifier.key) {
        "kotlin.reflect.KProperty$arity" -> false
        "kotlin.reflect.KMutableProperty$arity" -> true
        else -> return null
    }
    return PropertyReferenceType(arguments.dropLast(1), arguments.last(), mutable)
}
