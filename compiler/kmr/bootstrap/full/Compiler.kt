package dev.kjs.kmr.bootstrap

import dev.evilkt.kmr.ir.compileToIr
import dev.evilkt.kmr.resolve.Klib
import dev.evilkt.kmr.resolve.LibraryPlatform
import org.jetbrains.kotlin.ir.util.dumpOrFail
import dev.kjs.kmr.compileToEsm

/** Whole-compiler boundary. Only source text and the external libraries cross it. */
fun compileModule(sources: Map<String, String>, moduleName: String, libraries: List<ByteArray>, main: Boolean): String =
    compileToEsm(sources, moduleName, libraries.map { Klib.read(it) }, main)

fun dumpModule(sources: Map<String, String>, moduleName: String, libraries: List<ByteArray>): String =
    compileToIr(sources, moduleName, LibraryPlatform.JS, libraries.map { Klib.read(it) }).dumpOrFail()
