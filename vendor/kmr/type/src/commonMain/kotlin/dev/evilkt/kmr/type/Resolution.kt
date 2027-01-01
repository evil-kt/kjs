package dev.evilkt.kmr.type

sealed interface Resolution {
    data class Selected(val binding: Binding, val type: KType) : Resolution
    data class Ambiguous(val candidates: List<Binding>) : Resolution
    data class Invalid(val reasons: List<String>) : Resolution
    data class Deferred(val reasons: List<String>) : Resolution
    data object NotFound : Resolution
}

/** Null arguments mean a property read. An empty argument list means a zero-argument call. */
fun TypeSystem.resolve(
    lookup: Lookup,
    arguments: List<Argument>? = null,
    expectedType: KType? = null
): Resolution {
    require(!lookup.query.prefix) { "Use candidates for prefix lookup" }
    val errors = mutableListOf<String>()
    for (group in candidates(lookup)) {
        val valid = mutableListOf<Resolution.Selected>()
        val deferred = mutableListOf<String>()
        for (candidate in group) {
            val decl = candidate.declaration
            if (decl !is CallableDeclaration || (decl is FunctionDeclaration) != (arguments != null)) continue
            val binding = bindArguments(candidate, decl, arguments.orEmpty())
            if (binding == null) {
                errors += "${candidate.name}: arguments do not match"
                continue
            }
            val context = InferenceContext(this, lookup, binding, arguments.orEmpty(), expectedType)
            when (val result = inferResult(context, decl)) {
                is InferenceResult.Resolved -> valid += Resolution.Selected(binding, result.type)
                is InferenceResult.Invalid -> errors += result.reason
                is InferenceResult.Deferred -> deferred += result.reason
                InferenceResult.NotApplicable -> error("Missing default inference")
            }
        }
        if (deferred.isNotEmpty()) return Resolution.Deferred(deferred)
        if (valid.isNotEmpty()) {
            val best = valid.filter { candidate ->
                valid.none { other -> other !== candidate && moreSpecific(other.binding, candidate.binding) }
            }
            return best.singleOrNull() ?: Resolution.Ambiguous(best.map { it.binding })
        }
    }
    return if (errors.isEmpty()) Resolution.NotFound else Resolution.Invalid(errors)
}

/** Compare declared input types only. An external conversion does not imply inheritance. */
private fun TypeSystem.moreSpecific(left: Binding, right: Binding): Boolean {
    fun inputs(binding: Binding): List<KType> {
        val extension = (binding.declaration as CallableDeclaration).extensionReceiver
        return listOfNotNull(extension?.let(binding.substitution::apply)) + binding.parameterTypes
    }
    val a = inputs(left)
    val b = inputs(right)
    return a.size == b.size && a.indices.all { isSubtype(a[it], b[it]) } &&
        a.indices.any { !isSubtype(b[it], a[it]) }
}

private fun TypeSystem.bindArguments(
    candidate: Binding,
    decl: CallableDeclaration,
    arguments: List<Argument>
): Binding? {
    val parameters = (decl as? FunctionDeclaration)?.parameters.orEmpty()
    if (parameters.size != arguments.size) return null
    var substitution = candidate.substitution
    for ((index, argument) in arguments.withIndex()) {
        substitution = match(parameters[index], argument.type, decl, substitution) ?: return null
    }
    return candidate.copy(substitution = substitution)
}

private fun TypeSystem.inferResult(context: InferenceContext, decl: CallableDeclaration): InferenceResult {
    for (rule in inferenceRules) {
        val result = rule.infer(context)
        if (result != InferenceResult.NotApplicable) return result
    }
    val substitution = context.binding.substitution
    val missing = (0 until decl.typeParameterCount).any { TypeParameter(decl.id, it) !in substitution.entries }
    if (missing) return InferenceResult.Deferred("Missing type arguments for ${decl.name}")
    return InferenceResult.Resolved(substitution.apply(decl.result))
}
