@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)
package dev.kjs.query

import org.jetbrains.kotlin.descriptors.Modality
import org.jetbrains.kotlin.descriptors.Visibilities
import org.jetbrains.kotlin.fir.declarations.FirProperty
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.declarations.getAnnotationByClassId
import org.jetbrains.kotlin.fir.declarations.getStringArgument
import org.jetbrains.kotlin.fir.resolve.providers.symbolProvider
import org.jetbrains.kotlin.fir.symbols.impl.FirRegularClassSymbol
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.name.Name

private val nativeTypeId = ClassId.topLevel(FqName("dev.kjs.JsType"))
private val binaryClasses = listOf("ArrayBuffer", "DataView", "Int8Array", "Uint8Array", "Uint8ClampedArray",
    "Int16Array", "Uint16Array", "Int32Array", "Uint32Array", "Float32Array", "Float64Array")
    .associateWith { ClassId.topLevel(FqName("org.khronos.webgl.$it")) }

internal fun binaryClass(name: String, session: FirSession): ClassId? {
    val id = binaryClasses[name] ?: return null
    val symbol = session.symbolProvider.getClassLikeSymbolByClassId(id) as? FirRegularClassSymbol ?: return null
    return id.takeIf { !symbol.fir.origin.fromSource && symbol.fir.status.isExternal }
}

internal fun ConeKotlinType.binaryName(session: FirSession?): String? {
    val id = classId ?: return null
    if (session == null || id.packageFqName.asString() != "org.khronos.webgl") return null
    val name = id.shortClassName.asString()
    return name.takeIf { binaryClass(name,session) == id }
}

internal data class NativeResult(val carrier: NativeType, val readonlyKeys: Boolean)
private val inlineId = ClassId.topLevel(FqName("dev.kjs.KjsInline"))
private val identifier = Regex("[A-Za-z_$][A-Za-z0-9_$]*")
private val moduleName = Regex("(?:@[A-Za-z0-9_~-][A-Za-z0-9._~-]*/)?[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*")

// This relation belongs to the declared Kotlin class. Never inherit it from
// a base class: boxed and native instances can share the same abstract base.
internal data class NativeType(val owner: String, val module: String, val name: String,
                               val property: String, val writable: Boolean) {
    fun application(args: List<TsType>) = TsType("externalType", name, listOf(
        TsType("module", module), TsType("origin", owner, listOf(TsType("v1", property, listOf(TsType(if (writable) "var" else "val")))))
    ) + args)
}

internal fun nativeReferenceIsValid(module: String, name: String, property: String, arity: Int): Boolean =
    moduleName.matches(module) && identifier.matches(name) &&
        (property.isEmpty() || identifier.matches(property) && arity == 1)

internal fun ConeKotlinType.nativeType(session: FirSession): NativeType? {
    val id = classId ?: return null
    if (id.isLocal || id.isNestedClass || id.packageFqName.asString().startsWith("kotlin.")) return null
    val cls = session.symbolProvider.getClassLikeSymbolByClassId(id) as? FirRegularClassSymbol ?: return null
    if (cls.fir.annotations.isEmpty()) return null
    val annotations = cls.resolvedAnnotationsWithArguments
    val marker = annotations.getAnnotationByClassId(nativeTypeId, session) ?: return null
    val status = cls.fir.status
    if (!status.isExternal && (status.modality != Modality.FINAL ||
            annotations.getAnnotationByClassId(inlineId, session) == null)) return null
    fun argument(name: String) = with(session) { marker.getStringArgument(Name.identifier(name)).orEmpty() }
    val module = argument("module")
    val name = argument("name")
    val property = argument("valueProperty")
    val owner = id.asSingleFqName().asString()
    require(nativeReferenceIsValid(module, name, property, cls.typeParameterSymbols.size)) {
        "@JsType on $owner requires a package, an exported identifier and an optional unary payload property"
    }
    val field = if (property.isEmpty()) null else cls.fir.declarations.filterIsInstance<FirProperty>()
        .singleOrNull { it.name.asString() == property && it.status.visibility == Visibilities.Public }
    val writable = field?.isVar == true && field.setter?.status?.visibility == Visibilities.Public
    return NativeType(owner, module, name, property, writable)
}
