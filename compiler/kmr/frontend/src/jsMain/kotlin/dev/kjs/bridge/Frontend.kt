@file:OptIn(ExperimentalJsExport::class)
package dev.kjs.bridge

import dev.evilkt.kmr.ir.compileToIr
import dev.evilkt.kmr.resolve.LibraryPlatform
import dev.evilkt.kmr.resolve.Klib
import kotlin.io.encoding.Base64
import org.jetbrains.kotlin.ir.util.dumpOrFail

/** Diagnostic entry point to compare the JS frontend to the Wasm build. */
@JsExport
fun inspectIr(module: String, paths: Array<String>, texts: Array<String>, libraries: Array<String>): String {
    require(paths.isNotEmpty() && paths.size == texts.size && paths.toSet().size == paths.size)
    return compileToIr(paths.zip(texts).toMap(), module, LibraryPlatform.JS,
        libraries.map { Klib.read(Base64.decode(it)) }).dumpOrFail()
}
