package dev.kjs.query

import org.jetbrains.kotlin.GeneratedDeclarationKey
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.expressions.impl.FirResolvedArgumentList
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName

internal fun KotlinBinding.classType(name: String) = ClassId.topLevel(FqName(name)).constructClassLikeType(emptyArray(),false)

// Different providers or signatures can have the same erased Kotlin type.
// Carry the selected lowering through FIR2IR on the synthetic declaration.
internal data class InvokeKey(val binding: KotlinBinding) : GeneratedDeclarationKey()

// Number alone could also be a boxed Long. Check each supplied argument
// after nested generic calls and integer literals have their final types.
internal fun KotlinBinding.checkScalars(call: FirFunctionCall, report: (FirExpression,String) -> Unit) {
    if (scalars.isEmpty()) return
    val arguments = (call.argumentList as? FirResolvedArgumentList)?.mapping ?: return
    for ((arg,p) in arguments) {
        val key = p.name.asString()
        val scalar = scalars[key] ?: continue
        val input = (arg as? FirNamedArgumentExpression)?.expression ?: arg
        val raw = input.resolvedType
        val actual = if (raw is ConeIntegerLiteralType) raw.getApproximatedType() else raw
        if (actual is ConeDynamicType || actual.hasError()) continue
        if (scalar.numeric) when (actual.classId?.asSingleFqName()?.asString()) {
            "kotlin.Int","kotlin.Double","kotlin.Nothing" -> Unit
            else -> {
                report(input,"TS2345 Expected an Int or Double for TS number parameter '$key', got $actual")
                continue
            }
        }
        val value = (input as? FirLiteralExpression)?.value ?: continue
        if (scalar.values.isNotEmpty() && scalar.values.none {
                if (value is Number) value.toDouble()==it.text.toDoubleOrNull() else value.toString()==it.text
            }) report(input,"TS2345 Expected '$key' to be one of " + scalar.values.joinToString { it.text })
    }
}

// The record classifier used *inside* a slot is not a superclass of values
// created by jsObject. Accept a covariant read-only view at the input, then
// check its original element type against the substituted contract below.
// Require an independent inference site for each free type variable.
internal fun KotlinBinding.recordInput(t: TsType): Boolean {
    if (t.kind != "readonlyArray" || t.only.kind != "record") return false
    val variables = generics.filter { t.only.parameter(it.text) }
    return variables.isNotEmpty() && variables.all { v -> parameters.any { p ->
        val input = p.only
        p.kind == "required" && (input.kind == "param" && input.text == v.text ||
            input.kind in setOf("array","nullable","readonlyArray") && input.only == TsType("param",v.text))
    } }
}

// K2 owns inference and callback context. Reuse the ordinary TS structural
// checker on its final substitutions, including named arguments and aliases.
internal fun KotlinBinding.checkArguments(call: FirFunctionCall, session: FirSession,
                                          registry: TypeProjection, report: (FirExpression,String) -> Unit) {
    val arguments = (call.argumentList as? FirResolvedArgumentList)?.mapping?.entries
        ?.associate { it.value.name.asString() to it.key }.orEmpty()
    for (p in parameters) {
        if (!recordInput(p.only)) continue
        val value = arguments[p.text] ?: continue
        val arg = (value as? FirNamedArgumentExpression)?.expression ?: value
        if (arg.resolvedType.hasError()) continue
        try {
            val vars = mutableMapOf<String,TsType>()
            for ((i,v) in generics.withIndex()) if (p.only.parameter(v.text)) {
                val projection = call.typeArguments.getOrNull(i) as? FirTypeProjectionWithVariance
                val type = (projection?.typeRef as? FirResolvedTypeRef)?.coneType
                    ?: unsupported("missing substitution for "+v.text)
                vars[v.text] = registry.argumentType(typed(type,session))
            }
            val expected = registry.plan.substitute(p.only,vars)
            val actual = registry.argumentType(typed(arg.resolvedType,session))
            if (!registry.operations().assignable(actual,expected))
                report(arg,"TS2345 Expected ${expected.describe()} for '${p.text}', got ${actual.describe()}")
        } catch (e: NoRule) {
            report(arg,"Cannot verify '${p.text}': ${e.reason}")
        } catch (e: IllegalArgumentException) {
            report(arg,e.message.orEmpty())
        }
    }
    for ((i,generic) in generics.withIndex()) {
        val bound = generic.parts.singleOrNull()?.takeIf { it.kind=="record" || it.kind=="object" }
        val keys = parameters.filter { it.only.kind=="keys" && it.only.parts.singleOrNull()?.text==generic.text }
        if (bound==null && keys.isEmpty()) continue
        val projection = call.typeArguments.getOrNull(i) as? FirTypeProjectionWithVariance ?: continue
        val type = (projection.typeRef as? FirResolvedTypeRef)?.coneType ?: continue
        if (type is ConeDynamicType || type.hasError()) continue
        val source = parameters.firstNotNullOfOrNull { p ->
            if (p.only.kind!="function" && p.only.parameter(generic.text)) arguments[p.text] else null
        } ?: call
        try {
            val actual = registry.argumentType(type.viewKey(registry)?.let { TsType("shape",it) } ?: typed(type,session))
            val ops = registry.operations()
            if (bound!=null && !ops.assignable(actual,bound)) {
                report(source,"TS2344 Type ${actual.describe()} does not satisfy ${generic.text} constraint ${bound.describe()}")
                continue
            }
            for (p in keys) {
                val input = arguments[p.text] ?: continue
                val arg = ((input as? FirWrappedArgumentExpression)?.expression ?: input) as? FirLiteralExpression ?: continue
                val key = arg.value as? String ?: continue
                val allowed = ops.eval(unary("keys",actual))
                if (!ops.assignable(TsType("text",key),allowed))
                    report(arg,"TS2322 Key '$key' is not assignable to keyof ${generic.text} (${allowed.describe()})")
            }
        } catch (e: NoRule) {
            report(source,"Cannot verify ${generic.text} constraint: ${e.reason}")
        } catch (e: IllegalArgumentException) {
            report(source,e.message.orEmpty())
        }
    }
}
