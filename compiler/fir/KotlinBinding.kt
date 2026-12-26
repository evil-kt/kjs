package dev.kjs.query

import org.jetbrains.kotlin.GeneratedDeclarationKey
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.expressions.impl.FirResolvedArgumentList
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName

// The declaration and its module stay in Node. Only a portable callable
// contract travels with a view. Its implementation is resolved by the
// consuming environment, never by executing instructions from a KLIB.
internal data class JsCallbackPolicy(val type: TsType, val scope: String, val waits: Boolean?, val handlesRejection: Boolean?)

internal data class KotlinBinding(val contract: TsType, private val lowering: TsType?) {
    val target = lowering?.get(0)?.text
    val operation = contract.text
    val context = contract[0].text.takeIf { it.isNotEmpty() }
    val result = contract[1].text
    val generics = contract.parts.firstOrNull { it.kind=="generics" }?.parts.orEmpty()
    val keys = contract.parts.firstOrNull { it.kind=="keys" }?.parts.orEmpty().associate { it.text to it.only.text }
    val parameters = contract.parts.drop(2).dropWhile { it.kind=="keys" || it.kind=="generics" }
    val callbacks: Map<String,JsCallbackPolicy>
    val scoped = lowering?.parts?.drop(1)?.any { it[0].text=="context" }==true

    init {
        require(contract.kind == "invoke" && contract[0].kind == "context" && contract[1].kind == "result")
        require(parameters.all { it.kind in setOf("required","optional") && it.parts.size == 1 })
        require(parameters.distinctBy { it.text }.size == parameters.size)
        val policies = lowering?.parts?.drop(1).orEmpty().associateBy { it.text }
        callbacks = parameters.mapNotNull { p ->
            val policy = policies[p.text] ?: policies["*"] ?: return@mapNotNull null
            val type = p.only
            if (type.kind!="function" || type.parts.lastOrNull()?.kind!="void") return@mapNotNull null
            require(policy.kind=="callback" && policy.parts.map { it.kind }==listOf("scope","waits","handlesRejection"))
            require(policy[0].text!="context" || context!=null)
            p.text to JsCallbackPolicy(type,policy[0].text,policy[1].text.toBooleanStrictOrNull(),
                policy[2].text.toBooleanStrictOrNull())
        }.toMap()
    }
    fun classType(name: String) = ClassId.topLevel(FqName(name)).constructClassLikeType(emptyArray(),false)
}

// Different providers or signatures can have the same erased Kotlin type.
// Carry the selected lowering through FIR2IR on the synthetic declaration.
internal data class InvokeKey(val binding: KotlinBinding) : GeneratedDeclarationKey()

// K2 owns inference and callback context. Reuse the ordinary TS structural
// checker on its final substitutions, including named arguments and aliases.
internal fun KotlinBinding.checkArguments(call: FirFunctionCall, session: FirSession,
                                          registry: TypeProjection, report: (FirExpression,String) -> Unit) {
    val arguments = (call.argumentList as? FirResolvedArgumentList)?.mapping?.entries
        ?.associate { it.value.name.asString() to it.key }.orEmpty()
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
            val ops = TypeOperations(registry.plan,registry.rows)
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
