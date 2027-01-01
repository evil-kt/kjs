package dev.evilkt.kmr.compiler

/** A native declaration can have multiple names, calling conventions and projections. */
data class ExternalId(val target: String, val variant: String, val declaration: LinkName) {
    init { require(target.isNotBlank() && variant.isNotBlank()) }
}
data class BindingId(val source: ExternalId, val entry: String) {
    init { require(entry.isNotBlank()) }
}

/** A stable name, and its current physical token when the origin is available. */
data class DeclarationOrigin(val spelling: String, val location: Span? = null)
