@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)

package dev.kjs.query

import com.intellij.openapi.progress.ProgressManager
import com.intellij.psi.util.PsiTreeUtil
import dev.evilkt.kmr.compiler.FlowBody
import dev.evilkt.kmr.compiler.InvocationGraph
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.contracts.description.EventOccurrencesRange
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.references.*
import org.jetbrains.kotlin.fir.resolve.dfa.cfg.*
import org.jetbrains.kotlin.fir.symbols.impl.FirNamedFunctionSymbol
import org.jetbrains.kotlin.psi
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

/** PSI sites are relative to an invocation. A lambda literal still has only
 * one physical range, even when the same call body runs at several points. */
internal data class ValueSite(val expression: KtExpression, val frame: CallFrame)

internal class CallFrame(
    val graph: ControlFlowGraph?, val layout: InvocationGraph.Frame?,
    val parent: CallFrame? = null,
    val arguments: List<ValueSite> = emptyList(), val receiver: ValueSite? = null
) {
    val values = mutableMapOf<KtExpression,List<ValueSite?>>()
    val implicit = mutableMapOf<KtNameReferenceExpression,ValueSite>()
    fun ownerOf(expression: KtExpression): CallFrame {
        val body = graph?.declaration?.source?.psi
        return if (parent == null || body == null || PsiTreeUtil.isAncestor(body,expression,false)) this
            else parent.ownerOf(expression)
    }
    fun ownerOf(target: FirDeclaration?): CallFrame? =
        if (target == null) null else if (graph?.declaration === target) this else parent?.ownerOf(target)
}

/** The Kotlin host proves which callbacks run. KMR connects their local
 * points in execution order. No PSI or FIR objects leave the read action. */
internal class InvocationFlows(private val planner: CallbackPlanner) {
    val layout = InvocationGraph()
    val frames = mutableListOf<CallFrame>()
    val root get() = frames.first()
    val deferred = mutableSetOf<Pair<CallFrame,ControlFlowGraph>>()
    private val templates = mutableMapOf<ControlFlowGraph,Template>()
    private var expansion = 0
    private val contexts = mutableMapOf<KtLambdaExpression,MutableList<CallFrame>>()
    private val selected = mutableMapOf<Callback.Local,ControlFlowGraph>()
    private val active = mutableSetOf<ControlFlowGraph>()

    fun contexts(selector: KtNameReferenceExpression): List<CallFrame> =
        contexts[selector.getParentOfType<KtLambdaExpression>(true)] ?: listOf(root)

    private class Template(graph: ControlFlowGraph) {
        val order = graph.nodes.withIndex().associate { it.value to it.index }
        val children = graph.subGraphs.mapNotNull { child ->
            val literal = child.declaration?.source?.psi as? KtFunctionLiteral ?: return@mapNotNull null
            literal to child
        }.toMap()
        private val incoming = graph.nodes.map { node ->
            // K2's postponed-lambda edge is not an alternative execution
            // path past a call. We splice proven callbacks into the ordinary
            // edge and account for unproven writes separately in KotlinFlow.
            val call = node is FunctionCallExitNode &&
                node.previousNodes.any { it is FunctionCallEnterNode && !it.isDead }
            node.previousNodes.mapNotNull { previous ->
                if (call && (previous is PostponedLambdaExitNode || previous is MergePostponedLambdaExitsNode))
                    return@mapNotNull null
                val edge = node.edgeFrom(previous).kind
                if (edge.usedInCfa && !edge.isDead) order[previous] else null
            }
        }
        val body = FlowBody(incoming,order.getValue(graph.enterNode),order.getValue(graph.exitNode))
    }

    private fun template(graph: ControlFlowGraph) = templates.getOrPut(graph) { Template(graph) }
    private fun childOf(target: Callback.Local) =
        target.lexical.graph?.let { template(it).children[target.literal.functionLiteral] }

    private fun receiver(frame: CallFrame, value: FirExpression?): ValueSite? {
        val target = (value as? FirThisReceiverExpression)?.calleeReference?.boundSymbol?.fir ?: return null
        val owner = (target as? FirReceiverParameter)?.containingDeclarationSymbol?.fir ?: target
        return frame.ownerOf(owner)?.receiver
    }

    context(_: KaSession)
    fun build(graph: ControlFlowGraph?) {
        include(CallFrame(graph,graph?.let { layout.root(template(it).body) }))
        for ((lambda,child) in selected) {
            if (!planner.escapes(lambda)) deferred.remove(lambda.lexical to child)
        }
        // An unaccounted use may execute later. Include a conservative read
        // context as well as the known calls, instead of losing that path.
        for ((parent,child) in deferred) {
            val literal = child.declaration?.source?.psi as? KtFunctionLiteral ?: continue
            val lambda = literal.parent as? KtLambdaExpression ?: continue
            contexts.getOrPut(lambda) { mutableListOf() }.add(parent)
        }
    }

    context(_: KaSession)
    private fun include(frame: CallFrame) {
        frames.add(frame)
        val graph = frame.graph ?: return
        val template = template(graph)
        active.add(graph)
        for (child in graph.subGraphs) deferred.add(frame to child)
        for ((index,node) in graph.nodes.withIndex()) {
            if (node.isDead) continue
            if (node is QualifiedAccessNode) {
                val access = node.fir
                val source = access.source?.psi as? KtExpression ?: continue
                val param = (access.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol?.fir as? FirValueParameter
                val owner = param?.containingDeclarationSymbol?.fir as? FirAnonymousFunction
                val input = if (owner != null) frame.ownerOf(owner)?.arguments?.getOrNull(owner.valueParameters.indexOf(param))
                    else receiver(frame,access)
                if (input != null) frame.values[source] = listOf(input)
                if (source is KtNameReferenceExpression && access.explicitReceiver == null)
                    receiver(frame,access.dispatchReceiver)?.let { frame.implicit[source] = it }
            }
            if (node !is FunctionCallExitNode) continue
            val call = node.fir as? FirFunctionCall ?: continue
            val symbol = (call.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol as? FirNamedFunctionSymbol ?: continue
            val id = symbol.callableId.asSingleFqName().asString()
            val expression = call.source?.psi as? KtExpression ?: continue
            val dot = expression as? KtDotQualifiedExpression
            val callee = (dot?.selectorExpression ?: expression) as? KtCallExpression ?: continue
            val before = node.previousNodes.singleOrNull { it is FunctionCallEnterNode && !it.isDead } ?: continue
            val location = template.order[before] ?: continue
            val input = dot?.let { ValueSite(it.receiverExpression,frame) }
            val scope = id=="kotlin.let" || id=="kotlin.also" || id=="kotlin.run"
            val direct = CallbackPlanner.functionInvoke.matches(id)
            if (!scope && !direct) {
                val fn = symbol.source?.psi as? KtNamedFunction ?: continue
                if (!planner.mayInvoke(fn)) continue
            }
            val calls = planner.plan(callee,frame,input,direct,scope) { target ->
                val child = childOf(target) ?: return@plan false
                val fn = child.declaration as? FirAnonymousFunction ?: return@plan false
                // K2 records invocationKind on a literal argument. For a
                // stored lambda the resolved stdlib call supplies the proof.
                val inlineLiteral = scope && callee.valueArguments.singleOrNull()?.getArgumentExpression() == target.literal
                child !in active && (!inlineLiteral || fn.invocationKind == EventOccurrencesRange.EXACTLY_ONCE)
            }
            for ((callback,arguments) in calls) {
                ProgressManager.checkCanceled()
                if (callback is Callback.Saved) {
                    frame.values[expression] = listOf(if (id=="kotlin.also") input else callback.input)
                    continue
                }
                val target = callback as Callback.Local
                val literal = target.literal
                val child = checkNotNull(childOf(target))
                // Nested repeaters can expand exponentially. Invalidate the
                // query rather than publish a partial set of rename targets.
                expansion += child.nodes.size
                check(expansion <= 20_000 && active.size < 64) { "KMR callback expansion limit exceeded" }
                val next = frame.layout!!.invoke(location,index,template(child).body)
                val nested = CallFrame(child,next,target.lexical,arguments,
                    if (scope && id=="kotlin.run") input else null)
                contexts.getOrPut(literal) { mutableListOf() }.add(nested)
                selected[target] = child
                include(nested)
                frame.values[expression] = if (id=="kotlin.also") listOf(input)
                    else child.returnValues(literal.bodyExpression?.statements?.lastOrNull()).map {
                        it?.let { value -> ValueSite(value,nested) }
                    }
            }
        }
        active.remove(graph)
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
