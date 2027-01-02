@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)

package dev.kjs.query

import java.io.File
import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.backend.common.lower.DeclarationIrBuilder
import org.jetbrains.kotlin.cli.common.messages.CompilerMessageLocation
import org.jetbrains.kotlin.cli.common.messages.CompilerMessageSeverity
import org.jetbrains.kotlin.cli.common.messages.MessageCollector
import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.descriptors.DescriptorVisibilities
import org.jetbrains.kotlin.ir.builders.*
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.ir.expressions.IrConst
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.name.Name

internal val localExport = FqName("dev.kjs.JsModuleExport")

// Export user declarations before the KLIB index is collected. The ordinary
// JS backend owns class layouts, suspend bridges, generics and ES bindings.
internal class PublicInterop(private val messages: MessageCollector) : IrGenerationExtension {
    override fun generate(moduleFragment: IrModuleFragment, pluginContext: IrPluginContext) {
        val input = System.getenv("KJS_EXPORT_SOURCES")?.let(::File)?.takeIf { it.isFile } ?: return
        // JVM 与编译器可能用不同的分隔符表示同一个 Windows 源文件。
        val sources = input.readText().split('\u0000').mapTo(hashSetOf(), ::File)
        val export = FqName("kotlin.js.JsExport")
        val ignore = FqName("kotlin.js.JsExport.Ignore")
        val hide = FqName("dev.kjs.JsIgnore")
        val cls = ClassId.topLevel(export)
        val exportCtor by lazy { pluginContext.referenceConstructors(cls).single() }
        val localCtor by lazy { pluginContext.referenceConstructors(ClassId.topLevel(localExport)).single() }
        val ignoreCtor by lazy { pluginContext.referenceConstructors(cls.createNestedClassId(Name.identifier("Ignore"))).single() }
        val jsName = jsNameId.asSingleFqName()
        val nameCtor by lazy { pluginContext.referenceConstructors(jsNameId).single() }
        fun problem(decl: IrDeclaration, message: String) {
            val file = decl.file.fileEntry
            val offset = decl.startOffset.coerceAtLeast(0)
            messages.report(CompilerMessageSeverity.ERROR, message,
                CompilerMessageLocation.create(file.name, file.getLineNumber(offset)+1, file.getColumnNumber(offset)+1, null))
        }
        fun handle(decl: IrDeclaration, top: Boolean, auto: Boolean, names: MutableSet<String>) {
            if (decl !is IrDeclarationWithVisibility || decl.visibility != DescriptorVisibilities.PUBLIC ||
                decl.origin != IrDeclarationOrigin.DEFINED || decl is IrPossiblyExternalDeclaration && decl.isExternal) return
            if (decl !is IrClass && decl !is IrSimpleFunction && decl !is IrProperty && decl !is IrConstructor) return
            val builder = DeclarationIrBuilder(pluginContext,decl.symbol,decl.startOffset,decl.endOffset)
            if (decl.hasAnnotation(ignore)) return
            val hidden = decl.getAnnotation(hide)
            if (hidden!=null && top && !decl.hasAnnotation(export) && !decl.file.hasAnnotation(export)) {
                // The absence of an export is sufficient here. Avoid forcing a
                // resident linker to load two new annotation constructors on
                // the first opt-out. Kotlin visibility and FIR are unchanged.
                decl.annotations = decl.annotations - hidden
                return
            }
            if (hidden!=null || decl is IrSimpleFunction && decl.typeParameters.any { it.isReified } ||
                decl is IrClass && decl.kind==ClassKind.ANNOTATION_CLASS) {
                decl.annotations += builder.irAnnotation(ignoreCtor)
                return
            }
            if (top && !auto && !decl.hasAnnotation(export) && !decl.file.hasAnnotation(export)) return
            if (top && auto && !decl.hasAnnotation(export)) {
                decl.annotations += listOf(builder.irAnnotation(exportCtor),builder.irAnnotation(localCtor))
            }
            if (decl is IrConstructor) {
                if (decl.isPrimary) return
                // A secondary constructor requires a named static JS entry.
                // Use the spelling already chosen by Kotlin's declaration writer.
                if (!decl.hasAnnotation(jsName)) {
                    val factory = "new_"+(decl.parent as IrClass).name.asString()
                    decl.annotations += builder.irAnnotation(nameCtor).apply { arguments[0] = builder.irString(factory) }
                }
            }
            val name = decl.getAnnotation(jsName)?.arguments?.filterIsInstance<IrConst>()
                ?.firstOrNull()?.value as? String ?: (decl as? IrDeclarationWithName)?.name?.asString() ?: return
            // K2 checks explicit top-level clashes. In classes, adding an
            // export after FIR could otherwise emit two JS methods with the
            // same name, silently replacing the first implementation.
            val slot = if (decl is IrConstructor || !top && decl is IrClass) "static:$name" else name
            if (!names.add(slot)) problem(decl,
                "Conflicting JavaScript export '$name'. Give the declarations distinct @JsName values or use @JsIgnore.")
            if (decl is IrClass) {
                val members=mutableSetOf<String>()
                decl.declarations.forEach { handle(it,false,false,members) }
            }
        }
        val entry = mutableSetOf<String>()
        for (file in moduleFragment.files) {
            if (File(file.fileEntry.name) !in sources) continue
            val auto = !file.hasAnnotation(hide) && !file.hasAnnotation(export)
            file.declarations.forEach { handle(it,true,auto,entry) }
        }
    }
}
