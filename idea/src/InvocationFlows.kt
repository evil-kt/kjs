@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)

package dev.kjs.query

import com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.contracts.description.EventOccurrencesRange
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.references.*
import org.jetbrains.kotlin.fir.resolve.dfa.cfg.*
import org.jetbrains.kotlin.fir.symbols.impl.FirNamedFunctionSymbol
import org.jetbrains.kotlin.psi
import org.jetbrains.kotlin.psi.*

/**
 * Inline only a proven invocation. K2 has both a direct call edge and a
 * postponed-lambda edge: keeping both would turn a definite store into
 * an optional store. Conditional callers still branch in the parent CFG.
 */
internal class InvocationFlows(graph: ControlFlowGraph?) {
    val nodes = mutableListOf<CFGNode<*>>()
    val deferred = mutableSetOf<ControlFlowGraph>()
    private val redirect = mutableMapOf<CFGNode<*>,CFGNode<*>>()
    private val inputs = mutableMapOf<FirDeclaration,KtExpression>()
    private val values = mutableMapOf<KtExpression,List<KtExpression?>>()
    private val implicit = mutableMapOf<KtNameReferenceExpression,KtExpression>()

    fun predecessor(node: CFGNode<*>) = redirect[node]
    fun value(expression: KtExpression) = values[expression]
    fun receiver(name: KtNameReferenceExpression) = implicit[name]

    private fun receiver(value: FirExpression?): KtExpression? {
        val target = (value as? FirThisReceiverExpression)?.calleeReference?.boundSymbol?.fir ?: return null
        val owner = (target as? FirReceiverParameter)?.containingDeclarationSymbol?.fir ?: target
        return inputs[owner]
    }

    init {
        if (graph != null) include(graph)
        for (node in nodes) if (node is QualifiedAccessNode) {
            val access = node.fir
            val source = access.source?.psi as? KtExpression ?: continue
            val param = (access.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol?.fir as? FirValueParameter
            val argument = param?.let { inputs[it.containingDeclarationSymbol.fir] } ?: receiver(access)
            if (argument != null) values[source] = listOf(argument)
            if (source is KtNameReferenceExpression && access.explicitReceiver == null) {
                receiver(access.dispatchReceiver)?.let { implicit[source] = it }
            }
        }
    }

    private fun include(graph: ControlFlowGraph) {
        nodes.addAll(graph.nodes.filterNot { it.isDead })
        val children = graph.subGraphs.associateBy { it.declaration?.source?.psi }
        deferred.addAll(graph.subGraphs)
        if (children.isEmpty()) return
        for (node in graph.nodes) {
            if (node !is FunctionCallExitNode || node.isDead) continue
            val call = node.fir as? FirFunctionCall ?: continue
            val symbol = (call.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol as? FirNamedFunctionSymbol ?: continue
            val id = symbol.callableId.asSingleFqName().asString()
            val expression = call.source?.psi as? KtExpression ?: continue
            val dot = expression as? KtDotQualifiedExpression
            val callee = (dot?.selectorExpression ?: expression) as? KtCallExpression ?: continue
            val lambda = when (id) {
                "kotlin.let", "kotlin.also", "kotlin.run" ->
                    callee.valueArguments.singleOrNull()?.getArgumentExpression() as? KtLambdaExpression
                "kotlin.Function0.invoke" -> directClosure(call,graph)
                else -> null
            } ?: continue
            val child = children[lambda.functionLiteral] ?: continue
            val fn = child.declaration as? FirAnonymousFunction ?: continue
            if (id != "kotlin.Function0.invoke" && fn.invocationKind != EventOccurrencesRange.EXACTLY_ONCE) continue
            val before = node.previousNodes.singleOrNull { it is FunctionCallEnterNode && !it.isDead } ?: continue
            if (!deferred.remove(child)) continue
            redirect[child.enterNode] = before
            redirect[node] = child.exitNode
            if (dot != null && id != "kotlin.Function0.invoke") inputs[fn] = dot.receiverExpression
            // also returns the receiver as evaluated before the lambda. For
            // let/run the last expression is only one of the possible exits.
            values[expression] = if (id == "kotlin.also") listOf(dot?.receiverExpression)
                else child.returnValues(lambda.bodyExpression?.statements?.lastOrNull())
            include(child)
        }
    }

    // A stable local lambda, called at exactly one syntactic site, with no
    // other references (including captures or escape as a callback).
    private fun directClosure(call: FirFunctionCall, graph: ControlFlowGraph): KtLambdaExpression? {
        val receiver = call.dispatchReceiver as? FirQualifiedAccessExpression ?: return null
        val ref = receiver.calleeReference as? FirResolvedNamedReference ?: return null
        val local = ref.resolvedSymbol.fir.source?.psi as? KtProperty ?: return null
        if (!local.isLocal || local.isVar || local.hasDelegate()) return null
        val lambda = local.initializer as? KtLambdaExpression ?: return null
        val scope = graph.declaration?.source?.psi ?: return null
        if (PsiTreeUtil.findChildrenOfType(scope,KtNameReferenceExpression::class.java)
                .count { it.getReferencedName()==local.name } != 1) return null
        return lambda
    }
}

/** Include explicit early returns targeting this function, not returns to an
 * enclosing function or a nested lambda. A missing value remains unknown. */
internal fun ControlFlowGraph.returnValues(tail: KtExpression?): List<KtExpression?> = buildList {
    for (node in nodes) {
        if (node !is JumpNode || node.isDead) continue
        val jump = node.fir as? FirReturnExpression ?: continue
        if (jump.target.labeledElement !== declaration) continue
        val source = jump.source?.psi as? KtReturnExpression ?: continue
        add(source.returnedExpression)
    }
    if (tail !is KtReturnExpression && tail !is KtThrowExpression) add(tail)
}
