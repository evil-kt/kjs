package dev.evilkt.kmr.resolve

internal actual fun builtinSources(maxArity: Int, platform: LibraryPlatform): List<String> =
    LibraryHeaders.sources(maxArity, platform)
