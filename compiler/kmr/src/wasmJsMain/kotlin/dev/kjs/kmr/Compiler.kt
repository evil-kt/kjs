@file:OptIn(kotlin.js.ExperimentalJsExport::class, kotlin.js.ExperimentalWasmJsInterop::class)

package dev.kjs.kmr

import dev.evilkt.kmr.fir.RawFirBuilder
import dev.evilkt.kmr.fir.dumpRawFir
import dev.evilkt.kmr.resolve.Klib
import kotlin.io.encoding.Base64
import kotlin.js.*

/** The host supplies file contents. No compiler process or JS evaluation is involved. */
@JsExport
fun compileKotlin(module: String, paths: JsArray<JsString>, texts: JsArray<JsString>, libraries: JsArray<JsString>, callMain: Boolean = false): String {
    require(paths.length == texts.length && paths.length > 0)
    val input = linkedMapOf<String, String>()
    for (i in 0 until paths.length) {
        val path = paths[i].toString()
        require(input.put(path, texts[i].toString()) == null) { "Duplicate source: $path" }
    }
    val deps = List(libraries.length) { Klib.read(Base64.decode(libraries[it].toString())) }
    return compileToEsm(input, module, deps, callMain)
}

@JsExport
fun observeSyntax(text: String): String = dev.kjs.syntax.syntaxTrace(text)
@JsExport
fun observeRawFir(path: String, text: String): String = RawFirBuilder().build(path, text).dumpRawFir()
