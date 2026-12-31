package dev.kjs.kmr

import dev.evilkt.kmr.ir.compileToIr
import kotlin.text.map
import kotlin.text.prependIndent
// Include the transitive declaration dependencies of IrDeclarationOrigin
// when the frontend is supplied as a JS KLIB.
import kotlin.properties.PropertyDelegateProvider
import kotlin.properties.ReadOnlyProperty
import dev.evilkt.kmr.resolve.Klib
import dev.evilkt.kmr.resolve.LibraryPlatform
import org.jetbrains.kotlin.descriptors.Visibilities
import org.jetbrains.kotlin.ir.IrElement
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.types.*

/** One compiler session and one ES module per call. No JVM compiler objects cross this boundary. */
fun compileToEsm(sources: Map<String, String>, moduleName: String = "main", libraries: List<Klib> = emptyList(),
                 callMain: Boolean = false): String =
    emitEsm(compileToIr(sources, moduleName, LibraryPlatform.JS, libraries), callMain)

fun emitEsm(module: IrModuleFragment, callMain: Boolean = false): String = Emitter(module).generate(callMain)

class BackendException(message: String) : Exception(message)

internal val IrDeclarationWithName.id get() = name.asString()

internal fun qualified(owner: IrDeclarationParent): String = when (owner) {
    is IrPackageFragment -> owner.packageFqName.asString()
    is IrClass -> listOf(qualified(owner.parent), owner.id).filter { it.isNotEmpty() }.joinToString(".")
    else -> "<local>"
}

internal fun IrType.className() = classOrNull?.owner?.let(::qualified)

internal fun IrDeclaration.inSource(): Boolean {
    var p = parent
    while (p is IrDeclaration) p = (p as IrDeclaration).parent
    return p is IrFile
}

internal fun <T> List<T>.tail(): List<T> = if (size < 2) emptyList<T>() else subList(1, size)

internal fun block(statements: List<String>): String =
    statements.filter { it.isNotBlank() }.joinToString("\n", "{\n", "\n}") { it.prependIndent("  ") }

/** Allocate by IR identity. Overloads, shadowed names and identically named
 * private declarations in different files can never accidentally share a JS binding. */
internal class Emitter(private val module: IrModuleFragment) {
    private val names = mutableMapOf<Any, String>()
    private val exports = linkedMapOf<String, MutableList<Pair<String, String>>>()
    private var declarations = mutableListOf<String>()
    private var initializers = mutableListOf<String>()
    private val imports = mutableMapOf<String, String>()
    private val files = mutableMapOf<IrDeclaration, IrFile>()
    var file: IrFile = module.files.first()
    private var nextId = 0

    fun fresh(hint: String): String {
        val safe = hint.map { if (it.code in 97..122 || it.code in 65..90 || it.code in 48..57 || it == '_') it else '_' }.joinToString("")
        return "k${nextId++}_$safe"
    }

    fun name(node: Any): String = names.getOrPut(node) {
        fresh((node as? IrDeclarationWithName)?.id ?: "tmp")
    }

    fun fail(site: IrElement, detail: String): Nothing {
        val entry = file.fileEntry
        val offset = site.startOffset.coerceAtLeast(0)
        throw BackendException("${entry.name}:${entry.getLineNumber(offset)+1}:${entry.getColumnNumber(offset)+1}: [KMR_JS_UNSUPPORTED] $detail")
    }

    fun export(d: IrDeclarationWithName, value: String) {
        if (d.parent !is IrFile || d.name.isSpecial || (d as? IrDeclarationWithVisibility)?.visibility != Visibilities.Public) return
        exports.getOrPut(d.id) { mutableListOf<Pair<String, String>>() }.add(qualified(d.parent) to value)
    }

    // A local class can close over parameters and local variables. Keep the
    // class and its generated members inside the current lexical block.
    fun localClass(c: IrClass): String {
        val savedDeclarations = declarations
        val savedInitializers = initializers
        declarations = mutableListOf()
        initializers = mutableListOf()
        try {
            val nested = Classes(this)
            nested.index(c)
            nested.emit()
            return (declarations + initializers).joinToString("\n")
        } finally {
            declarations = savedDeclarations
            initializers = savedInitializers
        }
    }

    fun declare(js: String) { declarations += js }
    fun initialize(js: String) { initializers += js }

    fun dependency(path: String): String = imports.getOrPut(path) { fresh("import") }

    fun external(d: IrDeclarationWithName): String {
        val source = files[d] ?: fail(d, "Unlinked external ${d.id}")
        val marker = (source.annotations + d.annotations).firstOrNull { it.type.className() == "kotlin.js.JsModule" }
        val specifier = (marker?.arguments?.firstOrNull() as? IrConst)?.value as? String
        if (specifier == null) return "globalThis[${quote(d.id)}]"
        val ns = dependency(specifier)
        return "$ns[${quote(d.id)}]"
    }

    fun generate(callMain: Boolean): String {
        val top = module.files.sortedBy { it.fileEntry.name }.flatMap { f ->
            f.declarations.onEach { files[it] = f }
        }
        if (top.isEmpty()) throw BackendException("Empty IR module")
        file = files.getValue(top.first())
        val classes = Classes(this)
        top.filterIsInstance<IrClass>().forEach { file = files.getValue(it); classes.index(it) }
        classes.emit()
        for (d in top) {
            file = files.getValue(d)
            when (d) {
                is IrClass, is IrTypeAlias -> Unit
                is IrSimpleFunction -> {
                    if (d.isExternal) continue
                    declare("function ${name(d)}" + Body(this, d).function())
                    export(d, name(d))
                }
                is IrProperty -> {
                    if (d.isExternal) continue
                    d.backingField?.let { field ->
                        declare("let ${name(field)};")
                        field.initializer?.let { init ->
                            initialize("${name(field)} = ${Body(this, null).expression(init.expression)};")
                        }
                    }
                    for (fn in listOf(d.getter, d.setter).mapNotNull { it }) {
                        declare("function ${name(fn)}" + Body(this, fn).function())
                    }
                    if (d.backingField != null && d.getter?.origin == IrDeclarationOrigin.DEFAULT_PROPERTY_ACCESSOR)
                        export(d, name(d.backingField!!))
                    else if (d.getter != null && d.getter!!.parameters.isEmpty() && d.visibility == Visibilities.Public)
                        exports.getOrPut("get_" + d.id) { mutableListOf<Pair<String,String>>() }.add(qualified(d.parent) to name(d.getter!!))
                }
                else -> fail(d, "Top-level ${d.toString()}")
            }
        }
        val exported = buildList<String> {
            for ((key, entries) in exports) for ((index, entry) in entries.withIndex()) {
                val alias = if (entries.size == 1) key else "${entry.first}.$key#$index"
                add("${entry.second} as ${quote(alias)}")
            }
        }
        return buildString {
            append("// Generated by kjs (KMR backend).").append("\n")
            for ((path, ns) in imports) append("import * as $ns from ${quote(path)};").append("\n")
            val helpers = Runtime.link(declarations + initializers)
            if (helpers.isNotEmpty()) append(helpers).append("\n")
            declarations.forEach { append(it).append("\n") }
            initializers.forEach { append(it).append("\n") }
            if (callMain) {
                val entry = top.filterIsInstance<IrSimpleFunction>().singleOrNull { it.id == "main" && !it.isExternal &&
                    (it.parameters.isEmpty() || it.parameters.singleOrNull()?.type?.className() == "kotlin.Array") }
                    ?: throw BackendException("Expected one main function")
                val args = if (entry.parameters.isEmpty()) "" else "process.argv.slice(2)"
                append("${name(entry)}($args);").append("\n")
            }
            append(exported.joinToString(",\n  ", "export {\n  ", "\n};")).append("\n")
        }
    }
}
