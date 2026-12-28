package dev.kjs.query

import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName

internal fun BindingRecord.view(registry: TypeProjection, args: List<TsType>): String? {
    if (args.size != variables.size) return null
    val concrete = registry.plan.substitute(record, variables.zip(args).toMap())
    return try { registry.project(concrete).text } catch (_: NoRule) { null }
}

internal fun FirTsTypes.bindingType(t: TsType, registry: TypeProjection, session: FirSession,
                                    parameter: (String) -> ConeKotlinType): ConeKotlinType {
    fun resolve(child: TsType) = bindingType(child,registry,session,parameter)
    registry.bindingRecords.byType[t]?.let { shape ->
        return registry.namedClass(shape.id,false).constructClassLikeType(shape.variables.map(parameter).toTypedArray(),false)
    }
    return when (t.kind) {
        "param" -> parameter(t.text)
        // Kotlin SAMs carry the DSL receiver. Retain K2's type variables all the
        // way down (Content<Scope<Row>>), including the native-list overload.
        "kotlin" -> (nestedDslId(t.text) ?: ClassId.topLevel(dslName(t.text))).constructClassLikeType(t.parts.map(::resolve).toTypedArray(),false)
        "keys" -> session.builtinTypes.stringType.coneType
        "function" -> ClassId.topLevel(FqName("kotlin.Function"+(t.parts.size-1)))
            .constructClassLikeType(t.parts.map(::resolve).toTypedArray(),false)
        "array","readonlyArray" -> {
            val item = resolve(t.only)
            val classifier = if (t.text=="ArrayList") ClassId.topLevel(FqName("kotlin.collections.ArrayList")) else arrayId
            classifier.constructClassLikeType(arrayOf(if(t.kind=="array") item else ConeKotlinTypeProjectionOut(item)),false)
        }
        "nullable" -> resolve(t.only).nullableView(t.text,session)
        "union" -> {
            val nonNull = t.parts.filterNot { it.kind=="null" || it.kind=="undefined" }
            if (nonNull.size==1 && nonNull.size<t.parts.size)
                resolve(nonNull.single()).nullableView(if (t.parts.any { it.kind=="undefined" }) "undefined" else "", session)
            else type(registry.project(t),registry)
        }
        else -> type(registry.project(t),registry)
    }
}
