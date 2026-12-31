package dev.kjs.kmr

import dev.evilkt.kmr.ir.compileToIr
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

class BackendException(message: String) : IllegalArgumentException(message)

internal fun quote(text: String): String = buildString {
    append('"')
    for (c in text) when (c) {
        '"' -> append("\\\"")
        '\\' -> append("\\\\")
        '\n' -> append("\\n")
        '\r' -> append("\\r")
        '\t' -> append("\\t")
        else -> if (c.code < 32 || c.isSurrogate() || c == '\u2028' || c == '\u2029')
            append("\\u" + c.code.toString(16).padStart(4, '0')) else append(c)
    }
    append('"')
}

internal val IrDeclarationWithName.id get() = name.asString()

internal fun qualified(owner: IrDeclarationParent): String = when (owner) {
    is IrPackageFragment -> owner.packageFqName.asString()
    is IrClass -> listOf(qualified(owner.parent), owner.id).filter { it.isNotEmpty() }.joinToString(".")
    else -> "<local>"
}

internal fun IrType.className() = classOrNull?.owner?.let(::qualified)

internal fun IrDeclaration.inSource(): Boolean {
    var p = parent
    while (p is IrDeclaration) p = p.parent
    return p is IrFile
}

internal fun block(statements: List<String>): String =
    statements.filter { it.isNotBlank() }.joinToString("\n", "{\n", "\n}") { it.prependIndent("  ") }

/** Allocate by IR identity. Overloads, shadowed names and identically named
 * private declarations in different files can never accidentally share a JS binding. */
internal class Emitter(private val module: IrModuleFragment) {
    private val names = mutableMapOf<Any, String>()
    private val exports = linkedMapOf<String, MutableList<Pair<String, String>>>()
    private val declarations = mutableListOf<String>()
    private val initializers = mutableListOf<String>()
    private val imports = mutableMapOf<String, String>()
    private val files = mutableMapOf<IrDeclaration, IrFile>()
    lateinit var file: IrFile
    private var nextId = 0

    fun fresh(hint: String): String {
        val safe = hint.map { if (it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '_') it else '_' }.joinToString("")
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
        exports.getOrPut(d.id) { mutableListOf() }.add(qualified(d.parent) to value)
    }

    fun declare(js: String) { declarations += js }
    fun initialize(js: String) { initializers += js }

    fun external(d: IrDeclarationWithName): String {
        val source = files[d] ?: fail(d, "Unlinked external ${d.id}")
        val marker = (source.annotations + d.annotations).firstOrNull { it.type.className() == "kotlin.js.JsModule" }
        val specifier = (marker?.arguments?.firstOrNull() as? IrConst)?.value as? String
        if (specifier == null) return "globalThis[${quote(d.id)}]"
        val ns = imports.getOrPut(specifier) { fresh("import") }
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
                    for (fn in listOfNotNull(d.getter, d.setter)) {
                        declare("function ${name(fn)}" + Body(this, fn).function())
                    }
                    if (d.backingField != null && d.getter?.origin == IrDeclarationOrigin.DEFAULT_PROPERTY_ACCESSOR)
                        export(d, name(d.backingField!!))
                    else if (d.getter != null && d.getter!!.parameters.isEmpty() && d.visibility == Visibilities.Public)
                        exports.getOrPut("get_" + d.id) { mutableListOf() }.add(qualified(d.parent) to name(d.getter!!))
                }
                else -> fail(d, "Top-level ${d::class.simpleName}")
            }
        }
        val exported = buildList {
            for ((key, entries) in exports) for ((index, entry) in entries.withIndex()) {
                val alias = if (entries.size == 1) key else "${entry.first}.$key#$index"
                add("${entry.second} as ${quote(alias)}")
            }
        }
        return buildString {
            appendLine("// Generated by kjs (KMR backend).")
            for ((path, ns) in imports) appendLine("import * as $ns from ${quote(path)};")
            val helpers = Runtime.link(declarations + initializers)
            if (helpers.isNotEmpty()) appendLine(helpers)
            declarations.forEach { appendLine(it) }
            initializers.forEach { appendLine(it) }
            if (callMain) {
                val entry = top.filterIsInstance<IrSimpleFunction>().singleOrNull { it.id == "main" && !it.isExternal &&
                    (it.parameters.isEmpty() || it.parameters.singleOrNull()?.type?.className() == "kotlin.Array") }
                    ?: throw BackendException("Expected one main function")
                val args = if (entry.parameters.isEmpty()) "" else "process.argv.slice(2)"
                appendLine("${name(entry)}($args);")
            }
            appendLine(exported.joinToString(",\n  ", "export {\n  ", "\n};"))
        }
    }
}
