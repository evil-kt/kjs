package dev.kjs.query

import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.expressions.impl.FirResolvedArgumentList
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.symbols.impl.FirNamedFunctionSymbol

// Only count direct resolved calls belonging to this lambda. Looking through
// branches, helper calls or another invocation would claim an input that the
// adapter cannot prove will be provided.
internal fun KotlinBinding.checkContent(call: FirFunctionCall, report: (FirExpression,String) -> Unit) {
    val rule = content ?: return
    val args = (call.argumentList as? FirResolvedArgumentList)?.mapping ?: return
    val supplied = args.values.mapTo(mutableSetOf()) { it.name.asString() }
    val block = args.entries.singleOrNull { it.value.name.asString()==rule.text }?.key
    var expression = block
    while (true) expression = when (expression) {
        is FirWrappedArgumentExpression -> expression.expression
        is FirFunctionTypeConversionExpression -> expression.expression
        else -> break
    }
    val lambda = (expression as? FirAnonymousFunctionExpression)?.anonymousFunction
    val members = rule.parts.drop(1)
    val body = rule[0].text
    var hasBody = false
    fun provide(input: String, source: FirExpression) {
        if (!supplied.add(input)) report(source,"Duplicate content for '$input'")
    }
    for (statement in lambda?.body?.statements.orEmpty()) {
        val item = (statement as? FirReturnExpression)?.result ?: statement
        if (statement is FirReturnExpression && item.source==null) continue
        val fn = item as? FirFunctionCall
        val target = (fn?.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol as? FirNamedFunctionSymbol
        val id = target?.callableId
        val field = if (id==null) null else members.singleOrNull {
            it[0].text==id.classId?.asSingleFqName()?.asString() && it[1].text==id.callableName.asString()
        }
        if (field!=null && fn!=null) {
            var receiver = fn.dispatchReceiver
            while (receiver is FirPropertyAccessExpression) receiver = receiver.dispatchReceiver
            val owner = (receiver as? FirThisReceiverExpression)?.calleeReference?.boundSymbol
            if (owner!=null && (owner==lambda?.symbol || owner==lambda?.receiverParameter?.symbol))
                provide(field.text,fn)
            else report(fn,"Content for '${field.text}' must belong to this receiver")
        } else hasBody = true
    }
    if (body.isNotEmpty() && hasBody && expression!=null) provide(body,expression)
    for (p in parameters) if (p.kind=="required" && p.text in contentInputs && p.text !in supplied) {
        val method = members.firstOrNull { it.text==p.text }?.get(1)?.text ?: rule.text
        report(expression ?: call,"Missing required input '${p.text}' or content '$method'")
    }
}
