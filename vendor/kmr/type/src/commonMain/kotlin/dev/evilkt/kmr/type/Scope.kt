package dev.evilkt.kmr.type

/** Prefix lookup is for completion. Resolution always uses an exact name. */
data class NameQuery(val name: String, val prefix: Boolean = false) {
    fun matches(candidate: String): Boolean = if (prefix) candidate.startsWith(name) else candidate == name
}

fun interface Scope {
    fun lookup(query: NameQuery): List<Binding>

    fun lookup(name: String) = lookup(NameQuery(name))

    companion object {
        fun of(bindings: List<Binding>): Scope = Scope { query -> bindings.filter { query.matches(it.name) } }
        fun combine(scopes: List<Scope>): Scope = Scope { query -> scopes.flatMap { it.lookup(query) } }
    }
}

/** Locals and implicit receivers are ordered from the innermost outwards. */
data class ResolutionContext(
    val file: KFile? = null,
    val position: Int = 0,
    val locals: List<Scope> = emptyList(),
    val implicitReceivers: List<KType> = emptyList()
)

sealed interface ScopeRequest {
    data class Declared(val container: DeclarationContainer) : ScopeRequest
    data class Member(val type: KType) : ScopeRequest
    data class Extension(val receiver: KType, val context: ResolutionContext) : ScopeRequest
    data class Lexical(val context: ResolutionContext) : ScopeRequest
}

/** Each provider is local to one TypeSystem. Scopes returned for the same request are peers. */
fun interface ScopeProvider {
    fun provide(request: ScopeRequest): List<Scope>
}

data class Lookup(
    val query: NameQuery,
    val receiver: KType? = null,
    val context: ResolutionContext = ResolutionContext()
)

/** Each scope in the result is a priority group. Combine peers before returning them. */
fun interface NameResolutionRule {
    fun scopes(lookup: Lookup, defaults: List<Scope>): List<Scope>
}
