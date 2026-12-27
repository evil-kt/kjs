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
        val pending = ArrayDeque<Pair<String,Int>>()
        val imported = sortedSetOf<String>()
        val annotation = FqName("dev.kjs.JsSignature")
        val export = FqName("kotlin.js.JsExport")
        val ignore = FqName("kotlin.js.JsExport.Ignore")
        val jsName = FqName("kotlin.js.JsName")
        val visible = setOf(DescriptorVisibilities.PUBLIC, DescriptorVisibilities.PROTECTED, DescriptorVisibilities.INTERNAL)
        val nativeStorage by lazy { pluginContext.referenceClass(storageId) != null }

        fun collect(id: String, depth: Int) {
            if (registry.isImported(id)) {
                imported.add(id)
                return
            }
            if (id in types) return
            require(types.size < 2048) { "KLIB projection graph exceeds 2048 entries" }
            val type = registry.exported(id,defer=depth>=8 || depth>0 && types.size>=256)
            types[id] = type
            fun visit(t: TsType) {
                if (t.kind == "shape") pending.addLast(t.text to depth+1)
                t.parts.forEach(::visit)
            }
            visit(type)
        }

        fun describe(kind: String, name: String, fn: IrFunction) {
            val method = fn as? IrSimpleFunction
            if (method?.isFakeOverride==true || fn.visibility !in visible) return
            val property = method?.correspondingPropertySymbol?.owner
            val suspending = method?.isSuspend==true
            // The generated external import is an implementation detail.
            if (fn.isExternal && fn.parent is IrFile && property != null) return
            val refs = sortedSetOf<String>()
            // IR has already lost K2's custom type attributes. Read the
            // inferred declaration through its FIR metadata source. The same
            // keys are serialized by JsTypeAttributes on the binary type.
            fun reference(type: ConeKotlinType) {
                type.viewKey(registry)?.let(refs::add)
                type.typeArguments.forEach { it.type?.let(::reference) }
            }
            val metadata = property?.metadata ?: fn.metadata
            val declaration = (metadata as? FirMetadataSource)?.fir as? FirCallableDeclaration
            val result = (declaration?.returnTypeRef as? FirResolvedTypeRef)?.coneType
            result?.let(::reference)
            (declaration?.receiverParameter?.typeRef as? FirResolvedTypeRef)?.coneType?.let(::reference)
            (declaration as? FirFunction)?.valueParameters?.forEach {
                (it.returnTypeRef as? FirResolvedTypeRef)?.coneType?.let(::reference)
            }
            val exposed = property ?: fn
            val signature = if (kind == "function" && (fn.returnType is IrDynamicType ||
                    fn.returnType.classFqName?.asString() == "dev.kjs.jsinfer"))
                fn.getAnnotation(annotation)?.arguments?.filterIsInstance<IrConst>()?.firstOrNull()?.value as? String else null
            val owner = fn.parent as? IrClass
            val owners = generateSequence(owner) { it.parent as? IrClass }.toList().asReversed()
            val root = owners.firstOrNull() ?: exposed
            val file = (owners.firstOrNull()?.parent ?: fn.parent) as? IrFile
            val exported = file != null && !fn.isExternal && fn.visibility == DescriptorVisibilities.PUBLIC &&
                exposed.getAnnotation(ignore) == null && fn.getAnnotation(ignore)==null &&
                owners.all { it.visibility == DescriptorVisibilities.PUBLIC && !it.isExternal && it.getAnnotation(ignore)==null } &&
                (root.getAnnotation(export) != null || file.getAnnotation(export) != null)
            if (onlyExports && !exported) return
            // A sorted set of referenced rows cannot tell the emitter which
            // one belongs to each parameter or result. Preserve the slots and
            // containers, but leave ordinary Kotlin types to the JS linker.
            val session = declaration?.moduleData?.session
            fun native(type: ConeKotlinType) = session?.let { type.nativeType(it) }
            fun containsView(type: ConeKotlinType): Boolean =
                type.classId == inferId || type.viewKey(registry) != null || native(type) != null ||
                    type.binaryName(session) != null || type.typeArguments.any { it.type?.let(::containsView) == true }
            fun slot(type: ConeKotlinType?): TsType {
                if (type == null || !containsView(type)) return TsType.missing
                if (type.classId == inferId && type.viewKey(registry) == null) return TsType("unknown")
                fun portable(t: TsType): TsType = when (t.kind) {
                    "shape" -> TsType("shape", t.text)
                    "array", "readonlyArray" -> unary(t.kind, portable(t[0]))
                    else -> t.copy(parts = t.parts.map(::portable))
                }
                return try {
                    fun describeType(t: ConeKotlinType): TsType {
                        fun arguments() = t.typeArguments.map { it.type?.let(::describeType) ?: TsType("unknown") }
                        val ref = native(t)
                        val applied = when {
                            ref != null -> ref.application(arguments())
                            t is ConeTypeParameterType -> TsType("param", t.lookupTag.name.asString())
                            t.classId == arrayId -> unary(if (t.typeArguments[0] is ConeKotlinTypeProjectionOut)
                                "readonlyArray" else "array",arguments().single())
                            t.classId == promiseId -> unary("promise",arguments().single())
                            t.classId == thenableId -> unary("promiseLike",arguments().single())
                            t.classId?.asSingleFqName()?.asString()?.startsWith("kotlin.Function") == true ->
                                TsType("function",parts=arguments())
                            else -> return portable(typed(t,session))
                        }
                        return if (t.isMarkedNullable) unary("nullable",applied) else applied
                    }
                    describeType(type)
                } catch (_: IllegalArgumentException) { TsType("unsupported") }
            }
            // Only enrich proven output values. Kotlin input parameters still
            // require the Kotlin ABI, which an arbitrary JS Map lacks.
            fun storage(type: ConeKotlinType): TsType? {
                // Keep the linker's spelling and nullability of the outer
                // container, enriching only proven storage inside it.
                val container = when (type.classId) {
                    promiseId -> "Promise"
                    thenableId -> "PromiseLike"
                    asyncIterableId -> "AsyncIterable"
                    in iterationTypes.values -> type.classId!!.shortClassName.asString().removePrefix("Js")
                    arrayId -> "Array"
                    else -> null
                }
                if (container!=null) {
                    val item = type.typeArguments.singleOrNull()?.type?.let(::storage) ?: return null
                    return TsType("nativeContainer",container,listOf(item))
                }
                val name = type.nativeCollectionName(null) ?: return null
                if (!name.startsWith("kotlin.collections.") || !nativeStorage) return null
                val args = type.typeArguments.map { it.type?.let(::storage) ?: TsType.missing }
                val kind = collectionKind(name,type.typeArguments.any { it is ConeKotlinTypeProjectionOut })
                return TsType("nativeCollection",kind,if (args.all { it==TsType.missing }) emptyList() else args)
            }
            val nativeResult = if (exported && result != null && !containsView(result)) storage(result) else null
            // The dev index survives scalar ABI edits. For those the new
            // linker declaration already includes the exact Promise boundary.
            // Retain every suspend flag in published KLIBs, but only index
            // dev signatures which really need a rewrite after linking.
            val asyncContract = suspending && (!onlyExports || fn.typeParameters.isNotEmpty() ||
                !owner?.typeParameters.isNullOrEmpty() || result?.classId==promiseId || result?.classId==thenableId)
            val hasMarker = exported && (asyncContract || nativeResult != null || result?.let(::containsView) == true ||
                fn.parameters.any { it.type.classFqName?.asString() == "dev.kjs.jsinfer" } ||
                (declaration as? FirFunction)?.valueParameters?.any {
                    (it.returnTypeRef as? FirResolvedTypeRef)?.coneType?.let(::containsView) == true
                } == true)
            if (refs.isEmpty() && signature == null && !hasMarker) return
            refs.forEach { pending.addLast(it to 0) }
            symbols += buildString {
                append("{\"name\":").append(quote(name)).append(",\"kind\":").append(quote(kind))
                // The Kotlin result is the value produced after resumption.
                // Only its JS call boundary introduces a Promise.
                if (suspending) append(",\"suspend\":true")
                append(",\"parameters\":").append(fn.parameters.joinToString(",", "[", "]") { quote(it.type.render()) })
                append(",\"result\":").append(quote(fn.returnType.render()))
                append(",\"types\":").append(refs.joinToString(",", "[", "]", transform = ::quote))
                if (exported) {
                    val external = if (fn is IrConstructor && fn.isPrimary) "constructor" else
                        (exposed.getAnnotation(jsName) ?: fn.getAnnotation(jsName))?.arguments?.filterIsInstance<IrConst>()
                        ?.firstOrNull()?.value as? String ?: (property?.name ?: fn.name).asString()
                    val inputs = listOfNotNull(declaration?.receiverParameter?.typeRef) +
                        (declaration as? FirFunction)?.valueParameters.orEmpty().map { it.returnTypeRef }
                    append(",\"jsExport\":{\"name\":").append(quote(external))
                    if (root.getAnnotation(localExport)!=null) append(",\"automatic\":true")
                    if (owner != null) {
                        val className = owners.joinToString(".") { cls ->
                            cls.getAnnotation(jsName)?.arguments?.filterIsInstance<IrConst>()
                                ?.firstOrNull()?.value as? String ?: cls.name.asString()
                        }
                        append(",\"owner\":").append(quote(className))
                    }
                    append(",\"inputs\":").append(inputs.joinToString(",", "[", "]") {
                        slot((it as? FirResolvedTypeRef)?.coneType).declarationJson()
                    })
                    append(",\"output\":").append((nativeResult ?: slot(result)).declarationJson())
                    val params = fn.parameters.filter { it != fn.dispatchReceiverParameter }
                    val rest = params.indexOfFirst { it.varargElementType != null }
                    if (rest >= 0) {
                        append(",\"vararg\":").append(rest)
                        val element = params[rest].varargElementType?.classFqName?.asString()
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
                    is IrClass -> if (decl.visibility in visible && !decl.isExternal) scan(decl)
                    is IrSimpleFunction -> describe("function", name, decl)
                    is IrConstructor -> describe("constructor", name, decl)
                    is IrProperty -> decl.getter?.let { describe("property", name, it) }
                }
            }
        }
        moduleFragment.files.forEach(::scan)
        if (symbols.isEmpty() && !onlyExports) return
        // A public root can also appear deep in a recursive application.
        // Visit every root before truncating any of its transitive children.
        while (pending.isNotEmpty()) {
            val (id,depth) = pending.removeFirst()
            collect(id,depth)
        }
        output.writeText(buildString {
            append("{\"irVersion\":").append(quote(TYPE_IR_VERSION))
            append(",\"symbols\":").append(symbols.sorted().joinToString(",", "[", "]"))
            append(",\"types\":").append(types.values.joinToString(",", "[", "]") { it.declarationJson() })
            append(",\"references\":").append(imported.joinToString(",", "[", "]", transform = ::quote))
            registry.named.catalog(types.values)?.let { append(",\"catalog\":").append(it.declarationJson()) }
            append('}')
        })
    }
}
