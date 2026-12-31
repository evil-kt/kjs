package dev.evilkt.kmr.resolve

/** A portable boundary for the KLIB reader in KMR. The JS host supplies bytes only. */
fun readArchive(bytes: ByteArray): Pair<String, Map<String, List<ByteArray>>> {
    val library = Klib.read(bytes)
    return library.name to library.fragments
}

/** Emit declarations for the target-appropriate number of FunctionN classes. */
fun generateHeaders(maxArity: Int): List<String> = LibraryHeaders.sources(maxArity, LibraryPlatform.JS)
