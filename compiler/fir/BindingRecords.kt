package dev.kjs.query

import java.security.MessageDigest
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName

// Keep free variables in structural callback arguments until K2 has inferred
// the call. A template carries no PSI or concrete call-site types. Imported
// KLIBs rebuild the same templates from their portable invoke contracts.
internal class BindingRecord(val record: TsType, val variables: List<String>) {
    val id: String = run {
        val bytes = MessageDigest.getInstance("SHA-256").digest(
            buildString { append("binding:"); record.encode(this) }.toByteArray())
        "row_" + java.util.HexFormat.of().formatHex(bytes,0,12)
    }
    fun view(registry: TypeProjection, args: List<TsType>): String? {
        if (args.size != variables.size) return null
        val concrete = registry.plan.substitute(record, variables.zip(args).toMap())
        return try { registry.project(concrete).text } catch (_: NoRule) { null }
    }
}

internal class BindingRecords(bindings: List<KotlinBinding>) {
    val byType = buildMap<TsType, BindingRecord> {
        fun collect(t: TsType): Set<String> {
            if (t.kind=="param") return setOf(t.text)
            if (t.parts.isEmpty()) return emptySet()
            val names = t.parts.flatMapTo(linkedSetOf(), ::collect)
            if (t.kind=="record" && names.isNotEmpty()) getOrPut(t) { BindingRecord(t,names.toList()) }
            return names
        }
        for (b in bindings) if (b.generics.isNotEmpty()) b.parameters.forEach { collect(it.only) }
    }
    val byId = byType.values.associateBy { it.id }
}

internal fun FirTsTypes.bindingType(t: TsType, registry: TypeProjection, session: FirSession,
                                    parameter: (String) -> ConeKotlinType): ConeKotlinType {
    fun resolve(child: TsType) = bindingType(child,registry,session,parameter)
    registry.bindingRecords.byType[t]?.let { shape ->
        return registry.namedClass(shape.id,false).constructClassLikeType(shape.variables.map(parameter).toTypedArray(),false)
    }
    return when (t.kind) {
        "param" -> parameter(t.text)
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
