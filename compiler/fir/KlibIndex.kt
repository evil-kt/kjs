@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)

package dev.kjs.query

import java.io.File
import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.descriptors.DescriptorVisibilities
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.fir.backend.FirMetadataSource
import org.jetbrains.kotlin.fir.declarations.FirCallableDeclaration
import org.jetbrains.kotlin.fir.declarations.FirFunction
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.ir.expressions.IrConst
import org.jetbrains.kotlin.ir.types.*
import org.jetbrains.kotlin.ir.util.fqNameWhenAvailable
import org.jetbrains.kotlin.ir.util.getAnnotation
import org.jetbrains.kotlin.ir.util.render
import org.jetbrains.kotlin.name.FqName

// Run once after FIR, before local IR erasure. The normal KLIB symbol table
// remains authoritative for Kotlin signatures. Only the reachable projection
// graph and call rules that Kotlin cannot express go in the resource.
internal class KlibIndex(private val output: File, private val onlyExports: Boolean = false) : IrGenerationExtension {
    override fun generate(moduleFragment: IrModuleFragment, pluginContext: IrPluginContext) {
        // The dev compiler restarts on every change to a top-level contract.
        // Keep its full first-round index across partial component builds.
        if (onlyExports && output.exists()) return
        val inference = Inference.cli
        val registry = inference.projection
        val symbols = mutableListOf<String>()
        val types = sortedMapOf<String,TsType>()
        val imported = sortedSetOf<String>()
        val annotation = FqName("dev.kjs.JsSignature")
        val export = FqName("kotlin.js.JsExport")
        val ignore = FqName("kotlin.js.JsExport.Ignore")
        val jsName = FqName("kotlin.js.JsName")
        val visible = setOf(DescriptorVisibilities.PUBLIC, DescriptorVisibilities.PROTECTED, DescriptorVisibilities.INTERNAL)

        fun collect(id: String) {
            if (registry.isImported(id)) {
                imported.add(id)
                return
            }
            if (id in types) return
            val type = registry.exported(id)
            types[id] = type
            fun visit(t: TsType) {
                if (t.kind == "shape") collect(t.text)
                t.parts.forEach(::visit)
            }
            visit(type)
        }

        fun describe(kind: String, name: String, fn: IrSimpleFunction) {
            if (fn.isFakeOverride || fn.visibility !in visible) return
            val refs = sortedSetOf<String>()
            // IR has already lost K2's custom type attributes. Read the
            // inferred declaration through its FIR metadata source. The same
            // keys are serialized by JsTypeAttributes on the binary type.
            fun reference(type: ConeKotlinType) {
                type.viewKey()?.let(refs::add)
                type.typeArguments.forEach { it.type?.let(::reference) }
            }
            val metadata = fn.correspondingPropertySymbol?.owner?.metadata ?: fn.metadata
            val declaration = (metadata as? FirMetadataSource)?.fir as? FirCallableDeclaration
            val result = (declaration?.returnTypeRef as? FirResolvedTypeRef)?.coneType
            result?.let(::reference)
            (declaration?.receiverParameter?.typeRef as? FirResolvedTypeRef)?.coneType?.let(::reference)
            (declaration as? FirFunction)?.valueParameters?.forEach {
                (it.returnTypeRef as? FirResolvedTypeRef)?.coneType?.let(::reference)
            }
            val signature = if (fn.parent is IrFile && fn.returnType.classFqName?.asString() == "dev.kjs.jsinfer")
                fn.getAnnotation(annotation)?.arguments?.filterIsInstance<IrConst>()?.firstOrNull()?.value as? String else null
            val file = fn.parent as? IrFile
            val exported = file != null && kind == "function" && fn.visibility == DescriptorVisibilities.PUBLIC &&
                fn.getAnnotation(ignore) == null && (fn.getAnnotation(export) != null || file.getAnnotation(export) != null)
            if (onlyExports && !exported) return
            // A sorted set of referenced rows cannot tell the emitter which
            // one belongs to each parameter or result. Preserve the slots and
            // containers, but leave ordinary Kotlin types to the JS linker.
            fun containsView(type: ConeKotlinType): Boolean =
                type.classId == inferId || type.viewKey() != null || type.typeArguments.any { it.type?.let(::containsView) == true }
            fun slot(type: ConeKotlinType?): TsType {
                if (type == null || !containsView(type)) return TsType.missing
                if (type.classId == inferId && type.viewKey() == null) return TsType("unknown")
                fun portable(t: TsType): TsType = when (t.kind) {
                    "shape" -> TsType("shape", t.text)
                    "array", "readonlyArray" -> unary(t.kind, portable(t[0]))
                    else -> t.copy(parts = t.parts.map(::portable))
                }
                return try { portable(typed(type)) } catch (_: IllegalArgumentException) { TsType("unsupported") }
            }
            val hasMarker = exported && (result?.let(::containsView) == true ||
                fn.parameters.any { it.type.classFqName?.asString() == "dev.kjs.jsinfer" })
            if (refs.isEmpty() && signature == null && !hasMarker) return
            refs.forEach(::collect)
            symbols += buildString {
                append("{\"name\":").append(quote(name)).append(",\"kind\":").append(quote(kind))
                append(",\"parameters\":").append(fn.parameters.joinToString(",", "[", "]") { quote(it.type.render()) })
                append(",\"result\":").append(quote(fn.returnType.render()))
                append(",\"types\":").append(refs.joinToString(",", "[", "]", transform = ::quote))
                if (exported) {
                    val external = fn.getAnnotation(jsName)?.arguments?.filterIsInstance<IrConst>()
                        ?.firstOrNull()?.value as? String ?: fn.name.asString()
                    val inputs = listOfNotNull(declaration?.receiverParameter?.typeRef) +
                        (declaration as? FirFunction)?.valueParameters.orEmpty().map { it.returnTypeRef }
                    append(",\"jsExport\":{\"name\":").append(quote(external))
                    append(",\"inputs\":").append(inputs.joinToString(",", "[", "]") {
                        slot((it as? FirResolvedTypeRef)?.coneType).declarationJson()
                    })
                    append(",\"output\":").append(slot(result).declarationJson())
                    val rest = fn.parameters.indexOfFirst { it.varargElementType != null }
                    if (rest >= 0) {
                        append(",\"vararg\":").append(rest)
                        val element = fn.parameters[rest].varargElementType?.classFqName?.asString()
                        if (element == "kotlin.Pair") append(",\"pairs\":true")
                    }
                    append('}')
                }
                if (signature != null) {
                    append(",\"signature\":").append(quote(signature))
                    val plan = inference.exportRule(Binding(fn.name.asString(),signature,name))
                    if (plan != null) append(",\"plan\":").append(plan.declarationJson())
                }
                append('}')
            }
        }

        fun scan(container: IrDeclarationContainer) {
            for (decl in container.declarations) {
                val name = (decl as? IrDeclarationWithName)?.fqNameWhenAvailable?.asString() ?: continue
                when (decl) {
                    is IrClass -> if (decl.visibility in visible) scan(decl)
                    is IrSimpleFunction -> describe("function", name, decl)
                    is IrProperty -> decl.getter?.let { describe("property", name, it) }
                }
            }
        }
        moduleFragment.files.forEach(::scan)
        if (symbols.isEmpty() && !onlyExports) return
        output.writeText(buildString {
            append("{\"irVersion\":").append(quote(TYPE_IR_VERSION))
            append(",\"symbols\":").append(symbols.sorted().joinToString(",", "[", "]"))
            append(",\"types\":").append(types.values.joinToString(",", "[", "]") { it.declarationJson() })
            append(",\"references\":").append(imported.joinToString(",", "[", "]", transform = ::quote))
            append('}')
        })
    }
}
