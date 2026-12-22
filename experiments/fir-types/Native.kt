// Negative controls for the pinned compiler only. This is not a supported plugin API.
@file:Suppress("SEALED_INHERITOR_IN_DIFFERENT_MODULE")
package org.jetbrains.kotlin.fir.types
class ConeTsType(val original: ConeClassLikeType): ConeSimpleKotlinType() {
    override val typeArguments get() = original.typeArguments
    override val attributes get() = original.attributes
    override fun equals(other: Any?) = other is ConeTsType && other.original == original
    override fun hashCode() = original.hashCode()
}
class ConeTsClass(val original: ConeClassLikeType): ConeClassLikeType() {
    override val typeArguments get() = original.typeArguments
    override val attributes get() = original.attributes
    override val isMarkedNullable get() = original.isMarkedNullable
    override val lookupTag get() = original.lookupTag
}

fun constructorOf(type: ConeRigidType): ConeTypeConstructorMarker? =
    (type as? ConeTsType)?.original?.lookupTag
fun nullability(type: ConeKotlinType, nullable: Boolean, ctx: ConeTypeContext, attrs: ConeAttributes, flag: Boolean): ConeKotlinType? =
    when (type) {
        is ConeTsClass -> ConeTsClass(type.original.withNullability(nullable,ctx,attrs,flag))
        is ConeTsType -> ConeTsType(type.original.withNullability(nullable,ctx,attrs,flag))
        else -> null
    }
fun attributes(type: ConeKotlinType, attrs: ConeAttributes): ConeKotlinType? = when (type) {
    is ConeTsType -> ConeTsType(type.original.withAttributes(attrs))
    is ConeTsClass -> ConeTsClass(type.original.withAttributes(attrs))
    else -> null
}

fun experimentalType(original: ConeClassLikeType): ConeKotlinType = when (System.getenv("KJS_PROBE_MODE")) {
    "raw" -> ConeTsType(original)
    "class" -> ConeTsClass(original)
    else -> original
}
