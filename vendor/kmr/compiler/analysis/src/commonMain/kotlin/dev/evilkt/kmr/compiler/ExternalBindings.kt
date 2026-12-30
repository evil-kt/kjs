package dev.evilkt.kmr.compiler

import dev.evilkt.kmr.type.*

// Snapshots and cache keys must be independent of the producer's iteration order.
private fun <V> Map<String, V>.ordered() = entries.sortedBy { it.key }.associate { it.toPair() }

/** The context of a projection. None of these fields is an editor revision or a temporary file name. */
data class TargetEnvironment(
    val variant: String = "default",
    val platformVersion: String = "",
    val stdlib: String = "",
    val capabilities: Set<String> = emptySet(),
    val options: Map<String, String> = emptyMap(),
    val contracts: Map<String, String> = emptyMap()
) {
    init { require(variant.isNotBlank()) }
    fun key() = listOf(variant, platformVersion, stdlib, capabilities.sorted(), options.ordered(), contracts.ordered())
}

/** Only detached, explicitly versioned values cross process and cache boundaries. */
data class PlatformPayload(val kind: String, val version: Int, val fields: Map<String, String>) {
    init { require(kind.isNotBlank() && version > 0) }
}

class PayloadCodec<T : Any>(
    val kind: String, val version: Int, val decode: (Map<String, String>) -> T
) {
    init { require(kind.isNotBlank() && version > 0) }
    fun payload(fields: Map<String, String>) = PlatformPayload(kind, version, fields.ordered())
}

/** Unknown or malformed payloads are cache misses. No class names are loaded from a snapshot. */
class PayloadRegistry(vararg registered: PayloadCodec<*>) {
    private val codecs = registered.associateBy { it.kind }.also { require(it.size == registered.size) }
    val versions: Map<String, Int> = codecs.mapValues { it.value.version }.ordered()
    fun decode(payload: PlatformPayload): Any? {
        val codec = codecs[payload.kind]?.takeIf { it.version == payload.version } ?: return null
        return try {
            codec.decode(payload.fields.toMap())
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: NoSuchElementException) {
            null
        }
    }

    fun restore(snapshot: ExternalSnapshot): ExternalSnapshot? {
        if (snapshot.format != ExternalSnapshot.FORMAT) return null
        val keys = hashSetOf<BindingId>()
        for (binding in snapshot.bindings) {
            if (decode(binding.payload) == null || binding.header.start < 0 ||
                binding.header.end < binding.header.start) return null
            keys += binding.id
        }
        return snapshot.takeIf { it.uses.all { use ->
            use.binding in keys && (use.value == null || decode(use.value) != null)
        } }
    }
}

data class ExternalBinding(
    val id: BindingId, val name: String, val header: Span, val origin: DeclarationOrigin,
    val payload: PlatformPayload, val writable: Boolean = false
)
data class BoundUse(val use: Span, val binding: BindingId, val value: PlatformPayload? = null)

data class ExternalSnapshot(
    val bindings: List<ExternalBinding>, val uses: List<BoundUse>, val format: Int = FORMAT
) {
    init {
        val ids = bindings.mapTo(hashSetOf()) { it.id }
        require(uses.all { it.binding in ids }) { "External use without binding" }
    }
    fun entries(id: ExternalId) = bindings.filter { it.id.source == id }
    fun bindingAt(path: String, offset: Int): ExternalBinding? {
        val key = uses.filter { it.use.path == path && offset in it.use.start until it.use.end }
            .map { it.binding }.distinct().singleOrNull() ?: return null
        return bindings.distinct().singleOrNull { it.id == key }
    }
    companion object {
        const val FORMAT = 1
        val EMPTY = ExternalSnapshot(emptyList(), emptyList())
        /** Join on the resolved declaration span, never on a rendered type or an unqualified name. */
        fun link(result: FrontendResult, entries: List<ExternalBinding>): ExternalSnapshot {
            val bindings = entries.distinct()
            val targets = bindings.groupBy { it.header }
            val uses = result.references.mapNotNull {
                val target = targets[it.target]?.singleOrNull() ?: return@mapNotNull null
                BoundUse(it.use, target.id)
            }
            return ExternalSnapshot(bindings, uses)
        }
    }
}

fun interface ProjectionProvider {
    fun project(input: ModuleInput, headers: List<Source>, result: FrontendResult): ExternalSnapshot
}

/** Visit detached source declarations with their lexical owner, including members of nested types. */
fun FrontendResult.forEachHeader(
    headers: List<Source>, visit: (Source, List<String>, Declaration, Span) -> Unit
) {
    val sources = headers.associateBy { it.path }
    fun walk(file: Source, owners: List<String>, declarations: List<Declaration>) {
        for (item in declarations) {
            origins[item.id]?.takeIf { it.path == file.path }?.let { visit(file, owners, item, it) }
            if (item is DeclarationContainer) walk(file, owners + item.name, item.declarations)
        }
    }
    for (file in files) sources[file.id]?.let { walk(it, emptyList(), file.declarations) }
}
