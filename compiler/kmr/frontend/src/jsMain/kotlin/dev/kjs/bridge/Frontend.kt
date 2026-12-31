package dev.kjs.bridge

import dev.evilkt.kmr.resolve.Klib

// SupportApi.kt executes the actual KMR ZIP reader in the current generation.
// The bridge only changes the representation of its collections.
internal fun decodedLibrary(parts: dynamic): Klib {
    val fragments = linkedMapOf<String, List<ByteArray>>()
    val packages: Array<String> = js("Array.from(parts[1].keys())")
    for (pkg in packages) {
        val metadata: Array<ByteArray> = parts[1].get(pkg)
        fragments[pkg] = metadata.asList()
    }
    return Klib(parts[0] as String, fragments)
}
