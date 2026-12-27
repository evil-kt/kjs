package dev.kjs.query

import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.resolve.providers.symbolProvider
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName

internal val storageId = ClassId.topLevel(FqName("kotlin.collections.JsNativeStorage"))

// MutableMap, Set and friends are interfaces. A map view, delegated class or
// third-party Set need not have JS internal slots. Keep a factory's guarantee
// on inferred types, including after an identity call, but never union it in.
internal object NativeStorage : ConeAttribute<NativeStorage>() {
    override val key get() = NativeStorage::class
    override val keepInInferredDeclarationType get() = true
    override val implementsEquality get() = true
    override fun union(other: NativeStorage?) = other
    override fun intersect(other: NativeStorage?) = this
    override fun add(other: NativeStorage?) = this
    override fun isSubtypeOf(other: NativeStorage?) = true
    override fun toString() = "JS collection"
}

internal fun ConeKotlinType.hasNativeStorage(): Boolean =
    attributes[NativeStorage::class] != null || customAnnotations.any {
        (it.annotationTypeRef as? FirResolvedTypeRef)?.coneType?.classId == storageId
    }

internal fun ConeKotlinType.isStorageInterface() = classId?.asSingleFqName()?.asString() in collectionInterfaces

internal fun ConeKotlinType.nativeCollectionName(session: FirSession?): String? {
    val name = classId?.asSingleFqName()?.asString() ?: return null
    if (name in jsClasses.values) return name
    if (name in collectionInterfaces) return name.takeIf { hasNativeStorage() }
    if (name !in concreteCollections) return null
    if (session != null && session.symbolProvider.getClassLikeSymbolByClassId(storageId) == null) return null
    return name
}

internal inline fun ConeKotlinType.collectionArgument(name: String, element: (ConeKotlinType) -> TsType): TsType {
    val projected = typeArguments.any { it is ConeKotlinTypeProjectionOut }
    val kind = collectionKind(name,projected)
    val args = typeArguments.map {
        val type = it.type
        if (it is ConeKotlinTypeProjectionIn || type == null)
            throw IllegalArgumentException("Expected a readable collection with known type arguments")
        element(type)
    }
    val origin = if (projected || name in jsClasses.values) "" else name
    return TsType(kind,origin,args)
}

internal fun TsType.collectionType(convert: (TsType) -> ConeKotlinType): ConeKotlinType {
    val name = collectionClass()
    val args = parts.map(convert).toTypedArray()
    val type = ClassId.topLevel(FqName(name)).constructClassLikeType(args,false)
    return if (name in collectionInterfaces) type.withAttributes(type.attributes.add(NativeStorage)) else type
}
