@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)
package dev.kjs.query

import org.jetbrains.kotlin.GeneratedDeclarationKey
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.visibilityChecker
import org.jetbrains.kotlin.fir.isVisible
import org.jetbrains.kotlin.fir.analysis.checkers.context.CheckerContext
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.expressions.impl.FirResolvedArgumentList
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.symbols.impl.FirPropertySymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirNamedFunctionSymbol
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.psi
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtNameReferenceExpression

internal fun KotlinBinding.classType(name: String) = ClassId.topLevel(FqName(name)).constructClassLikeType(emptyArray(),false)

// Different providers or signatures can have the same erased Kotlin type.
// Carry the selected lowering through FIR2IR on the synthetic declaration.
internal data class InvokeKey(val binding: KotlinBinding) : GeneratedDeclarationKey()

// Follow stable value aliases for diagnostics only. Never duplicate evaluation,
// inspect a delegated getter, or infer identity from a generic signature alone.
private fun FirExpression.inputOrigin(): FirExpression {
    var current=this
    repeat(12) {
        val expression=current
        current=when(expression) {
            is FirNamedArgumentExpression -> expression.expression
            is FirPropertyAccessExpression -> {
                val property=expression.propertySymbol()?.fir ?: return expression
                if (!property.isVal || !property.isLocal || property.delegate!=null) return expression
                property.initializer ?: return expression
            }
            is FirFunctionCall -> {
                val fn=(expression.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol as? FirNamedFunctionSymbol
                    ?: return expression
                if(!fn.fir.origin.fromSource || fn.typeParameterSymbols.size!=1) return expression
                val parameter=fn.valueParameterSymbols.singleOrNull() ?: return expression
                val source=fn.fir.source?.psi as? KtNamedFunction
                if(source!=null) {
                    // IDE sessions can leave an unrelated declaration's body lazy.
                    // An exact expression body consisting of its only parameter
                    // proves identity without resolving the file recursively.
                    val name=(source.bodyExpression as? KtNameReferenceExpression)?.getReferencedName()
                        ?: return expression
                    if(source.hasBlockBody() || source.valueParameters.singleOrNull()?.name!=name) return expression
                } else {
                    val body=fn.fir.body ?: return expression
                    if (body is FirLazyBlock) return expression
                    val result=(body.statements.singleOrNull() as? FirReturnExpression)?.result
                    val ref=(result as? FirPropertyAccessExpression)?.calleeReference as? FirResolvedNamedReference
                    if(ref?.resolvedSymbol!==parameter) return expression
                }
                expression.argumentList.arguments.singleOrNull() ?: return expression
            }
            else -> return expression
        }
    }
    return current
}

// Number alone could also be a boxed Long. Check each supplied argument
// after nested generic calls and integer literals have their final types.
internal fun KotlinBinding.checkScalars(call: FirFunctionCall, context: CheckerContext, client: Inference?,
                                        report: (FirExpression,String) -> Unit) {
    val session = context.session
    if (content!=null) checkContent(call,report)
    if (scalars.isEmpty() && writes.isEmpty()) return
    val arguments = (call.argumentList as? FirResolvedArgumentList)?.mapping ?: return
    if (writes.isNotEmpty()) {
        val supplied = arguments.values.map { it.name.asString() }.toSet()
        for (p in parameters) {
            val choices = alternatives[p.text] ?: continue
            if (p.kind=="required" && p.text !in supplied && choices.none { it in supplied })
                report(call,"Missing required input '${p.text}' or a binding: " + choices.joinToString())
        }
        val paired = mutableSetOf<String>()
        for ((arg,p) in arguments) {
            val name = p.name.asString()
            val rule = writes[name] ?: continue
            val input = (arg as? FirNamedArgumentExpression)?.expression ?: arg
            if (!paired.add(rule[0].text) || rule.parts.take(2).any { it.text in supplied })
                report(input,"Conflicting binding for '" + rule[0].text + "'")
            val ref = (input as? FirPropertyAccessExpression)?.calleeReference as? FirResolvedNamedReference
            val property = ref?.resolvedSymbol as? FirPropertySymbol
            if (input.resolvedType.hasError()) continue
            if (property?.isVar != true) {
                report(input,"Expected a writable property for '$name'")
                continue
            }
            val setter = property.setterSymbol
            val file = context.containingFileSymbol
            if (setter!=null && file!=null && !session.visibilityChecker.isVisible(setter,session,file,
                    context.containingDeclarations,input.dispatchReceiver)) {
                report(input,"Inaccessible setter for '$name'")
                continue
            }
            // K2 already checks the read direction. Independently check the
            // event's payload against the actual l-value after substitution.
            val exact = input.resolvedType.takeIf { !it.isMarkedNullable && it.typeArguments.isEmpty() }
                ?.classId?.asSingleFqName()?.asString()
            if (conversion(rule,exact)!=null) continue
            val event = parameters.first { it.text==rule[1].text }.only
            val payload = (if (event.kind=="nullable") event.only else event)[0]
            val inferred = call.typeArguments.map { ((it as? FirTypeProjectionWithVariance)?.typeRef as? FirResolvedTypeRef)?.coneType }
            val registry = client?.projection ?: continue
            if (generics.indices.any { inferred.getOrNull(it)==null && payload.parameter(generics[it].text) }) continue
            val incoming = session.tsTypes().bindingType(payload,registry,session) { variable ->
                checkNotNull(inferred[generics.indexOfFirst { it.text==variable }])
            }
            if (!incoming.isSubtypeOf(input.resolvedType,session))
                report(input,"Cannot write $incoming to '${name}' of type ${input.resolvedType}")
        }
    }
    for ((arg,p) in arguments) {
        val key = p.name.asString()
        val scalar = scalars[key] ?: continue
        val supplied = (arg as? FirNamedArgumentExpression)?.expression ?: arg
        val box = inputBox?.takeIf { key in boxed }
        val optional = parameters.any { it.text==key && it.kind=="optional" }
        val origin = if (box==null) supplied else supplied.inputOrigin()
        if (optional && origin.isUndefined()) continue
        val classifier = origin.resolvedType.classId?.asSingleFqName()?.asString()
        if (box!=null && classifier!=null && classifier==box.parts.getOrNull(1)?.text) continue
        var payload: ConeKotlinType? = null
        val input = if (box!=null && classifier==box.text) {
            val factory = origin as? FirFunctionCall
            val fn = (factory?.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol as? FirNamedFunctionSymbol
            val value = factory?.argumentList?.arguments?.singleOrNull()
            if (fn?.callableId?.asSingleFqName()?.asString()==box[0].text && value!=null) {
                value.inputOrigin()
            } else {
                val type=origin.resolvedType
                payload=type.typeArguments.singleOrNull()?.type
                if(type.isMarkedNullable || payload==null) {
                    report(supplied,"Cannot determine wrapped value for '$key'")
                    continue
                }
                supplied
            }
        } else supplied
        // Report at this call even when the evidence came from a different declaration.
        val location = if (origin===supplied) input else supplied
        val raw = payload ?: input.resolvedType
        val actual = if (raw is ConeIntegerLiteralType) raw.getApproximatedType() else raw
        if (actual is ConeDynamicType || actual.hasError()) continue
        val domain = scalar.domain
        if (domain != null) {
            if (optional && input.isUndefined()) continue
            if (payload!=null) {
                val problem=try {
                    if(client==null) "Missing TS checker" else client.checkWriteType(typed(actual,session),domain)
                } catch(e:IllegalArgumentException) { e.message ?: "Unknown wrapped value" }
                if(problem!=null) report(supplied,"TS2345 Invalid '$key': "+problem.removePrefix("TS2322 "))
                continue
            }
            // Kotlin approximates "x ?: undefined" as X?. In JS the null
            // branch becomes undefined. Check the original non-null values
            // without allowing explicit null at this call boundary.
            val present = (input as? FirElvisExpression)?.takeIf { optional && it.rhs.isUndefined() }?.lhs
            val expected = if (present == null) domain else unary("nullable",domain)
            if (client == null) report(location,"Missing TS checker for '$key'")
            else client.checkWrite(present ?: input,expected,session)?.let {
                report(location,"TS2345 Invalid '$key': " + it.removePrefix("TS2322 "))
            }
            continue
        }
        if (box!=null && !scalar.numeric) {
            val expected = parameters.first { it.text==key }.only
            val nullable = expected.parts.any { it.kind=="null" }
            if (optional && input.isUndefined()) continue
            if (nullable && actual.classId==org.jetbrains.kotlin.name.StandardClassIds.Nothing && actual.isMarkedNullable) continue
            val target = if (scalar.values.firstOrNull()?.kind=="bool") "kotlin.Boolean" else "kotlin.String"
            if (actual.classId?.asSingleFqName()?.asString()!=target || actual.isMarkedNullable && !nullable) {
                report(location,"TS2345 Expected $target for '$key', got $actual")
                continue
            }
        }
        if (scalar.numeric && box!=null && actual.isMarkedNullable && !input.isUndefined() &&
            parameters.first { it.text==key }.only.parts.none { it.kind=="null" }) {
            report(location,"TS2345 Expected a non-null number for '$key'")
            continue
        }
        if (scalar.numeric) when (actual.classId?.asSingleFqName()?.asString()) {
            "kotlin.Int","kotlin.Double","kotlin.Nothing" -> Unit
            else -> {
                report(location,"TS2345 Expected an Int or Double for TS number parameter '$key', got $actual")
                continue
            }
        }
        val value = (input as? FirLiteralExpression)?.value ?: continue
        if (scalar.values.isNotEmpty() && scalar.values.none {
                if (value is Number) value.toDouble()==it.text.toDoubleOrNull() else value.toString()==it.text
            }) report(location,"TS2345 Expected '$key' to be one of " + scalar.values.joinToString { it.text })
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
