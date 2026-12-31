package dev.evilkt.kmr.resolve

internal actual fun builtinSources(maxArity: Int, platform: LibraryPlatform): List<String> {
    require(platform == LibraryPlatform.JS)
    return generateHeaders(maxArity).asList()
}
