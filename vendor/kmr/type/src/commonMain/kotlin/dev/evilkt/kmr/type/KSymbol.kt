package dev.evilkt.kmr.type

/** Logical identity within one target's snapshot. Never derived from a source offset or a type shape. */
data class KSymbol(
    val id: SymbolId,
    val name: String,
    val kind: String,
    val owner: SymbolId? = null
) {
    init { require(name.isNotBlank() && kind.isNotBlank()) }
}

/** The provider chooses a part key. It need only be unique within the symbol. */
data class DeclarationId(val symbol: SymbolId, val key: String) {
    init { require(key.isNotBlank()) }
}
