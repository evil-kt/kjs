package dev.evilkt.kmr.compiler

/** Import roots and selector demand are target-independent. Resolution belongs to the platform. */
data class ForeignImport(val path: String, val wildcard: Boolean, val alias: String?, val origin: Span) {
    val visibleName: String get() = alias ?: path.substringAfterLast('.')
}

data class CallDemand(val name: String, val named: List<String>, val positional: Int, val trailingLambda: Boolean)

data class ForeignUses(
    val imports: List<ForeignImport>,
    // Resolve a star only against names actually referenced in files importing that namespace.
    val wildcardNames: Map<String, Set<String>>,
    val inheritedNames: Set<String>,
    val selectors: Set<String>,
    val calls: Set<CallDemand>,
    val bases: Set<String>,
    val constructedBases: Set<String>
) {
    /** Ignore ordering and source offsets when testing whether the existing projection is sufficient. */
    fun covers(next: ForeignUses): Boolean =
        imports.map { Triple(it.path, it.alias, it.wildcard) }.toSet() ==
            next.imports.map { Triple(it.path, it.alias, it.wildcard) }.toSet() &&
            next.wildcardNames.all { (key, names) -> wildcardNames[key].orEmpty().containsAll(names) } &&
            inheritedNames.containsAll(next.inheritedNames) && selectors.containsAll(next.selectors) &&
            calls.containsAll(next.calls) && bases.containsAll(next.bases) &&
            constructedBases == next.constructedBases
}
