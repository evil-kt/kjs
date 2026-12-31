package dev.evilkt.kmr.resolve

/** Keep the parser independent of the producer of the standard library declarations. */
internal expect fun builtinSources(maxArity: Int, platform: LibraryPlatform): List<String>
