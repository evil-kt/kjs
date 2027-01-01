package dev.kjs.query

import dev.evilkt.kmr.compiler.*
import dev.evilkt.kmr.ide.DocumentVersion
import dev.evilkt.kmr.ide.SymbolEdits
import dev.evilkt.kmr.type.DeclarationId
import dev.evilkt.kmr.type.KSymbol
import dev.evilkt.kmr.type.SymbolId

/** Positions in a declaration snapshot. Never a destination for an editor write. */
internal data class ExportPart(val key: ExportKey, val token: Span, val role: DeclarationRole)

private fun ExportKey.link() = LinkName(module, "kotlin", listOf(owner).filter(String::isNotEmpty), kind, original, firKey.orEmpty())
internal fun ExportKey.symbol() = firKey?.let { SymbolId(module,it) } ?: link().symbol()

/**
 * Join a single generation of detached checker facts. Native PSI stays with the
 * Kotlin plugin, and the TS Program and virtual document mappings stay in Node.
 */
internal class KmrReferences(
    revision: Long, parts: List<ExportPart>, uses: List<SourceUse>, problems: Map<String,List<String>>
) {
    val graph: SymbolSnapshot
    private val physical: Map<SymbolUsage,List<SourceUse>>
    private val exports: Map<String,List<ExportKey>>

    init {
        val symbols = linkedMapOf<SymbolId,KSymbol>()
        val edges = linkedSetOf<SymbolRelation>()
        val bindings = mutableMapOf<BindingId,SymbolId>()
        val occurrences = linkedMapOf<SymbolUsage,MutableList<SourceUse>>()
        val keys = (parts.map { it.key } + uses.map { it.key }).distinct()
        exports = keys.groupBy { it.name }
        val classes = keys.filter { it.kind=="class" }.groupBy { Triple(it.module,it.kotlin,it.name) }
        val entries = keys.associateWith { key ->
            val link = key.link()
            val source = key.symbol()
            val owner = key.owner.takeIf(String::isNotEmpty)?.let {
                val id = classes[Triple(key.module,key.kotlin,it)]?.singleOrNull()?.symbol()
                    ?: LinkName(key.module,"kotlin",emptyList(),"class",it).symbol()
                symbols[id] = KSymbol(id,it,"class")
                id
            }
            symbols[source] = KSymbol(source,key.declared,key.kind,owner)
            val projected = link.copy(namespace="typescript").symbol()
            symbols[projected] = KSymbol(projected,key.name,key.kind,owner)
            edges += SymbolRelation(projected,source,RelationKind.PROJECTION,
                if (key.original==key.declared) NamingPolicy.FOLLOW else NamingPolicy.FIXED)
            val binding = BindingId(ExternalId("kjs",key.module,link),"export")
            bindings[binding] = projected
            binding
        }
        val declarations = parts.mapIndexed { index, part ->
            val id = bindings.getValue(entries.getValue(part.key))
            DeclarationPart(DeclarationId(id,index.toString()),DeclarationOrigin(part.key.name,part.token),setOf(part.role))
        }
        for (use in uses) {
            val key = use.key
            val binding = entries.getValue(key)
            val entry = bindings.getValue(binding)
            val target = use.projection?.let { local ->
                // A checker-created symbol can have more than one root. Retain
                // every edge even if only one token was mapped into the file.
                val view = LinkName(key.module,"ts-view",emptyList(),"derived",local).symbol()
                symbols[view] = KSymbol(view,key.name,"derived")
                edges += SymbolRelation(view,entry,RelationKind.DERIVED,NamingPolicy.FOLLOW)
                view
            } ?: entry
            val policy = when (use.form) {
                UsageForm.DIRECT -> NamingPolicy.FOLLOW
                UsageForm.DESTRUCTURE -> NamingPolicy.TRANSFORM
                UsageForm.NAVIGATE -> NamingPolicy.FIXED
                UsageForm.UNCERTAIN -> NamingPolicy.UNKNOWN
            }
            val selected = if (target == entry) binding else binding.copy(entry = "projection/"+use.projection)
            bindings[selected] = target
            val usage = SymbolUsage(target,Span(use.file,use.start,use.end),key.name,use.role,policy,selected)
            occurrences.getOrPut(usage) { mutableListOf() }.add(use)
        }
        physical = occurrences
        graph = SymbolSnapshot(revision,symbols.values,declarations,edges,occurrences.keys,bindings,problems)
    }

    fun at(file: String, offset: Int): SourceUse? {
        val occurrence = graph.at(file,offset).singleOrNull() ?: return null
        val trace = graph.trace(occurrence)
        if (trace.naming == NamingPolicy.UNKNOWN || trace.unique == null) return null
        return physical.getValue(occurrence).singleOrNull { it.key.symbol() == trace.unique }
    }

    fun usages(key: ExportKey) = graph.usages(key.symbol())
        .flatMap { physical.getValue(it) }.filter { it.key == key }.distinct()

    fun keys(name: String) = exports[name].orEmpty()

    /** PSI owns the actual write command. Check all mapped edits as a unit before it starts. */
    fun preview(key: ExportKey, next: String, documents: Map<String,DocumentVersion>) =
        SymbolEdits(graph).preview(key.symbol(),next,documents) { usage, name ->
            physical.getValue(usage).singleOrNull()?.replacement(name)
        }
}
