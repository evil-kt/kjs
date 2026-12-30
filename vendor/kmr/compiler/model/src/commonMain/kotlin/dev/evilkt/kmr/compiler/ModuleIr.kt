package dev.evilkt.kmr.compiler

import dev.evilkt.kmr.type.SymbolId

/**
 * The namespace is chosen by the backend (e.g. a library or a package). Source paths, offsets and list positions never
 * participate in linkage.
 */
data class LinkName(
    val module: String,
    val namespace: String,
    val owners: List<String>,
    val kind: String,
    val name: String,
    val discriminator: String = ""
) {
    init {
        require(module.isNotBlank() && namespace.isNotBlank() && kind.isNotBlank() && name.isNotBlank())
        require(owners.none { it.isBlank() })
    }

    fun symbol(): SymbolId {
        // Length prefixes also distinguish nested names from names containing separators.
        val parts = listOf(namespace) + owners + listOf(kind, name, discriminator)
        return SymbolId(module, parts.joinToString("") { "${it.length}:$it" })
    }
}

enum class DependencySite {
    SIGNATURE,
    IMPLEMENTATION,
    /** Changes to the target body also affect the generated code at this use (inline functions, macros). */
    INLINE
}

data class SymbolDependency(val from: SymbolId, val to: SymbolId, val site: DependencySite)

data class Definition<out D>(val id: SymbolId, val owner: SymbolId?, val signature: D)

/**
 * A backend supplies its own signatures and executable trees. Separate provenance allows an identical signature to move
 * without acquiring a different symbol or new dependencies.
 */
class ModuleIr<D : Any, B : Any>
internal constructor(
    val module: String,
    val declarations: Map<SymbolId, Definition<D>>,
    val bodies: Map<SymbolId, B>,
    val origins: Map<SymbolId, Span>,
    val dependencies: Set<SymbolDependency>
) {
    /** Reserve all symbols before binding bodies, including members in recursive libraries. */
    fun <S : Any> link(declare: (Definition<D>) -> S, implement: (S, B, Map<SymbolId, S>) -> Unit): Map<SymbolId, S> {
        val symbols = declarations.mapValues { declare(it.value) }
        for ((id, body) in bodies) implement(symbols.getValue(id), body, symbols)
        return symbols
    }
}

class ModuleIrBuilder<D : Any, B : Any>(val module: String) {
    private val declarations = linkedMapOf<SymbolId, Definition<D>>()
    private val bodies = linkedMapOf<SymbolId, B>()
    private val origins = linkedMapOf<SymbolId, Span>()
    private val dependencies = linkedSetOf<SymbolDependency>()

    fun declare(id: SymbolId, signature: D, owner: SymbolId? = null, origin: Span? = null) {
        require(id.module == module && id !in declarations) { "Foreign or duplicate definition $id" }
        require(owner == null || owner in declarations) { "Unknown owner $owner of $id" }
        declarations[id] = Definition(id, owner, signature)
        if (origin != null) origins[id] = origin
    }

    fun implement(id: SymbolId, body: B) {
        require(id in declarations && id !in bodies) { "Unbound or duplicate implementation $id" }
        bodies[id] = body
    }

    fun reference(from: SymbolId, to: SymbolId, site: DependencySite) {
        dependencies += SymbolDependency(from, to, site)
    }

    fun build(): ModuleIr<D, B> {
        for (edge in dependencies) {
            require(edge.from in declarations) { "Undeclared dependency source ${edge.from}" }
            require(edge.to.module != module || edge.to in declarations) { "Missing dependency ${edge.to}" }
            require(edge.site == DependencySite.SIGNATURE || edge.from in bodies) { "Missing body for ${edge.from}" }
        }
        return ModuleIr(module, declarations.toMap(), bodies.toMap(), origins.toMap(), dependencies.toSet())
    }
}
