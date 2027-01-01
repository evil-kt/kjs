package dev.evilkt.kmr.compiler

import dev.evilkt.kmr.type.DeclarationId
import dev.evilkt.kmr.type.KSymbol
import dev.evilkt.kmr.type.SymbolId

enum class DeclarationRole { CONTRACT, IMPLEMENTATION, CONTRIBUTION, READ, WRITE, CALL }

/** The effective declaration in TypeSystem stays unique. A part may have no physical token. */
data class DeclarationPart(
    val id: DeclarationId, val origin: DeclarationOrigin,
    val roles: Set<DeclarationRole> = setOf(DeclarationRole.CONTRIBUTION)
)

enum class RelationKind { ALIAS, REEXPORT, PROJECTION, DERIVED, OVERRIDE }
enum class NamingPolicy { FOLLOW, TRANSFORM, INDEPENDENT, FIXED, UNKNOWN }

/** Edges point from a derived symbol to its source. Overrides retain their own identity. */
data class SymbolRelation(
    val from: SymbolId, val to: SymbolId, val kind: RelationKind,
    val naming: NamingPolicy = NamingPolicy.UNKNOWN
)

enum class UsageRole { READ, WRITE, CALL, TYPE, IMPORT, EXPORT, REFERENCE, DECLARATION }

data class SymbolUsage(
    val target: SymbolId, val range: Span, val spelling: String,
    val role: UsageRole = UsageRole.REFERENCE,
    val naming: NamingPolicy = NamingPolicy.UNKNOWN,
    val binding: BindingId? = null
)

data class SymbolTrace(val roots: Set<SymbolId>, val naming: NamingPolicy, val complete: Boolean) {
    val unique get() = if (complete) roots.singleOrNull() else null
}

private fun NamingPolicy.then(next: NamingPolicy): NamingPolicy = when {
    this == NamingPolicy.INDEPENDENT || this == NamingPolicy.FIXED -> this
    this == NamingPolicy.UNKNOWN || next == NamingPolicy.UNKNOWN -> NamingPolicy.UNKNOWN
    next == NamingPolicy.FOLLOW -> this
    else -> next
}

/**
 * One detached index per analysis revision. Language adapters contribute proven relations.
 * Binding targets are resolved directly, without a generated Kotlin file or fake Span.
 */
class SymbolSnapshot(
    val revision: Long,
    symbols: Collection<KSymbol>,
    parts: Collection<DeclarationPart> = emptyList(),
    relations: Collection<SymbolRelation> = emptyList(),
    uses: Collection<SymbolUsage> = emptyList(),
    bindings: Map<BindingId, SymbolId> = emptyMap(),
    problems: Map<String, List<String>> = emptyMap()
) {
    private val symbols = symbols.distinct().associateBy { it.id }.also {
        require(it.size == symbols.distinct().size) { "Conflicting symbol definitions" }
    }
    private val bindings = bindings.toMap()
    private val parts = parts.map { it.copy(roles = it.roles.toSet()) }.distinct().also { entries ->
        require(entries.all { it.id.symbol in this.symbols && it.roles.isNotEmpty() })
        require(entries.distinctBy { it.id }.size == entries.size) { "Conflicting declaration parts" }
    }.groupBy { it.id.symbol }
    private val relations = relations.distinct().onEach {
        require(it.from in this.symbols && it.to in this.symbols) { "Missing relation endpoint" }
    }.groupBy { it.from }
    private val problems = problems.mapValues { it.value.toList() }
    private val occurrences = uses.distinct().onEach {
        require(it.target in this.symbols && it.range.start >= 0 && it.range.start < it.range.end)
        require(it.binding == null || this.bindings[it.binding] == it.target) { "Mismatched binding" }
    }
    private val byFile = occurrences.groupBy { it.range.path }
    private val traces = mutableMapOf<SymbolId, SymbolTrace>()

    init {
        require(this.bindings.values.all { it in this.symbols })
        require(this.symbols.values.all { it.owner == null || it.owner in this.symbols })
        // Finish all traversal before publishing the snapshot to concurrent readers.
        for (id in this.symbols.keys) resolve(id)
    }

    private val byTarget = occurrences.groupBy { it.target }
    private val incoming = this.relations.values.flatten().filter { it.kind != RelationKind.OVERRIDE }.groupBy { it.to }

    operator fun get(id: SymbolId): KSymbol? = symbols[id]
    fun binding(id: BindingId): SymbolId? = bindings[id]
    fun parts(id: SymbolId): List<DeclarationPart> = parts[id].orEmpty()
    fun relations(id: SymbolId): List<SymbolRelation> = relations[id].orEmpty()
    fun issues(module: String) = problems[module].orEmpty()
    fun trace(id: SymbolId) = traces.getValue(id)
    fun trace(use: SymbolUsage): SymbolTrace {
        val trace = trace(use.target)
        return trace.copy(naming = use.naming.then(trace.naming))
    }

    /** Includes ambiguous occurrences so a planner cannot silently miss them. */
    fun usages(id: SymbolId): List<SymbolUsage> = buildList {
        val seen = mutableSetOf<SymbolId>()
        val queue = ArrayDeque<SymbolId>()
        queue.add(id)
        while (queue.isNotEmpty()) {
            val next = queue.removeFirst()
            if (!seen.add(next)) continue
            addAll(byTarget[next].orEmpty())
            incoming[next].orEmpty().forEach { queue.add(it.from) }
        }
    }

    /** A single token may have several roles. Prefer inside hits over a preceding token. */
    fun at(path: String, offset: Int): List<SymbolUsage> {
        val local = byFile[path].orEmpty()
        return local.filter { offset in it.range.start until it.range.end }
            .ifEmpty { local.filter { it.range.end == offset } }
    }

    // Iterative postorder: re-export chains need not fit the JVM stack. A cycle, a
    // missing proof, or different policies on two paths cannot authorize an edit.
    private fun resolve(start: SymbolId) {
        if (start in traces) return
        val active = mutableSetOf<SymbolId>()
        val stack = ArrayDeque<SymbolId>()
        stack.add(start)
        while (stack.isNotEmpty()) {
            val id = stack.last()
            if (id in traces) { stack.removeLast(); continue }
            val edges = relations(id).filter { it.kind != RelationKind.OVERRIDE }
            if (active.add(id)) {
                for (edge in edges) if (edge.to !in active && edge.to !in traces) stack.add(edge.to)
                continue
            }
            stack.removeLast()
            active.remove(id)
            if (edges.isEmpty()) {
                traces[id] = SymbolTrace(setOf(id), NamingPolicy.FOLLOW, true)
                continue
            }
            val roots = linkedSetOf<SymbolId>()
            val policies = mutableSetOf<NamingPolicy>()
            var complete = true
            for (edge in edges) {
                val parent = traces[edge.to]
                if (parent == null || !parent.complete) complete = false
                if (parent != null) {
                    roots += parent.roots
                    policies += edge.naming.then(parent.naming)
                }
            }
            traces[id] = SymbolTrace(roots, policies.singleOrNull() ?: NamingPolicy.UNKNOWN, complete)
        }
    }
}
