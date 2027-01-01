package dev.evilkt.kmr.ide

import dev.evilkt.kmr.compiler.NamingPolicy
import dev.evilkt.kmr.compiler.SymbolSnapshot
import dev.evilkt.kmr.compiler.SymbolUsage
import dev.evilkt.kmr.type.SymbolId

/**
 * Build just the mapped edits. The native host owns the declaration,
 * its native references, semantic conflicts and the undo command.
 */
class SymbolEdits(private val snapshot: SymbolSnapshot) {
    fun preview(
        id: SymbolId, name: String, documents: Map<String, DocumentVersion>,
        transform: (SymbolUsage, String) -> String? = { _, _ -> null }
    ): EditPreview? {
        require(snapshot.issues(id.module).isEmpty()) { "Incomplete reference coverage" }
        require(snapshot.trace(id).unique == id) { "Select a source declaration" }
        val edits = snapshot.usages(id).mapNotNull { use ->
            val trace = snapshot.trace(use)
            require(trace.unique == id) { "Ambiguous or incomplete reference in ${use.range.path}" }
            val next = when (trace.naming) {
                NamingPolicy.INDEPENDENT, NamingPolicy.FIXED -> return@mapNotNull null
                NamingPolicy.FOLLOW -> name
                NamingPolicy.TRANSFORM -> requireNotNull(transform(use, name)) { "Missing spelling provider" }
                NamingPolicy.UNKNOWN -> error("Unconfirmed name in ${use.range.path}")
            }
            TokenEdit(use.range, use.spelling, next)
        }
        return if (edits.isEmpty()) null else EditPreview.prepare(documents, edits)
    }
}
