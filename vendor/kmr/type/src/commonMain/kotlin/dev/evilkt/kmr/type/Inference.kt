package dev.evilkt.kmr.type

enum class Relation { COMPATIBLE, INCOMPATIBLE, UNKNOWN }

fun interface TypeRelation {
    fun compare(actual: KType, expected: KType): Relation
}

data class Argument(val type: KType, val stringLiteral: String? = null)

data class InferenceContext(
    val system: TypeSystem,
    val lookup: Lookup,
    val binding: Binding,
    val arguments: List<Argument>,
    val expectedType: KType?
)

sealed interface InferenceResult {
    data object NotApplicable : InferenceResult
    data class Resolved(val type: KType) : InferenceResult
    data class Invalid(val reason: String) : InferenceResult
    data class Deferred(val reason: String) : InferenceResult
}

/** A rule may refine the result of a signature after input validation. */
fun interface InferenceRule {
    fun infer(context: InferenceContext): InferenceResult
}

internal fun TypeSystem.isSubtype(actual: KType, expected: KType): Boolean {
    if (actual == expected) return true
    if (expected is NullableType) return isSubtype((actual as? NullableType)?.element ?: actual, expected.element)
    return actual is ClassType && hierarchy(actual).any { it == expected }
}

private fun TypeSystem.conforms(actual: KType, expected: KType): Boolean {
    if (actual == expected) return true
    for (rule in relations) {
        when (rule.compare(actual, expected)) {
            Relation.COMPATIBLE -> return true
            Relation.INCOMPATIBLE -> return false
            Relation.UNKNOWN -> Unit
        }
    }
    return isSubtype(actual, expected)
}

private fun KType.hasParameterOf(owner: CallableDeclaration): Boolean = when (this) {
    is TypeParameter -> this.owner == owner.id && index in 0 until owner.typeParameterCount
    is AppliedType -> arguments.any { it.hasParameterOf(owner) }
    else -> false
}

/**
 * Match an invariant type pattern. Only the current callable's parameters are free.
 * A failed match discards the tentative bindings for this candidate.
 */
internal fun TypeSystem.match(
    formal: KType,
    actual: KType,
    owner: CallableDeclaration,
    known: TypeSubstitution
): TypeSubstitution? {
    val expected = known.apply(formal)
    if (!expected.hasParameterOf(owner)) return known.takeIf { conforms(actual, expected) }
    val bindings = known.entries.toMutableMap()
    fun unify(pattern: KType, value: KType, allowSubtype: Boolean): Boolean {
        if (pattern is TypeParameter && pattern.hasParameterOf(owner)) {
            val fixed = bindings[pattern]
            if (fixed == null) {
                bindings[pattern] = value
                return true
            }
            return if (allowSubtype) conforms(value, fixed) else value == fixed
        }
        if (pattern == value) return true
        if (allowSubtype && pattern is NullableType) {
            return unify(pattern.element, (value as? NullableType)?.element ?: value, true)
        }
        if (pattern !is AppliedType) return false
        val projected = if (allowSubtype && pattern is ClassType && value is ClassType) {
            hierarchy(value).filterIsInstance<ClassType>().firstOrNull { it.classifier == pattern.classifier }
        } else value
        if (projected !is AppliedType || projected.arguments.size != pattern.arguments.size) return false
        if (pattern.withArguments(projected.arguments) != projected) return false
        return pattern.arguments.indices.all { unify(pattern.arguments[it], projected.arguments[it], false) }
    }
    return if (unify(expected, actual, true)) TypeSubstitution(bindings) else null
}
