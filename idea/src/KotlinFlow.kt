@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class,
    org.jetbrains.kotlin.analysis.api.KaImplementationDetail::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)

package dev.kjs.query

import dev.evilkt.kmr.compiler.FlowPoint
import dev.evilkt.kmr.compiler.FlowStore
import dev.evilkt.kmr.compiler.FlowValue
import dev.evilkt.kmr.compiler.OriginFlow
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.low.level.api.fir.api.getResolutionFacade
import org.jetbrains.kotlin.analysis.low.level.api.fir.api.resolveToFirSymbol
import org.jetbrains.kotlin.fir.declarations.FirNamedFunction
import org.jetbrains.kotlin.fir.declarations.FirProperty
import org.jetbrains.kotlin.fir.declarations.FirResolvePhase
import org.jetbrains.kotlin.fir.expressions.FirQualifiedAccessExpression
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.resolve.dfa.controlFlowGraph
import org.jetbrains.kotlin.fir.resolve.dfa.cfg.*
import org.jetbrains.kotlin.psi
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtProperty

/**
 * Read the existing K2 graph while its session is alive. KMR receives only
 * dense point/slot numbers, live control flow edges and detached value facts.
 * A read inside a copied expression keeps its own point in the graph.
 */
internal class KotlinFlow private constructor(private val graph: ControlFlowGraph?) {
    val invocations = InvocationFlows(graph)
    private val nodes = invocations.nodes
    private val slots = mutableMapOf<FirProperty,Int>()
    private val reads = mutableMapOf<KtExpression,FlowValue.Read>()

    private fun slot(property: FirProperty): Int = slots.getOrPut(property) { slots.size }
    private fun local(access: FirQualifiedAccessExpression?): FirProperty? {
        val target = (access?.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol?.fir
        return (target as? FirProperty)?.takeIf { it.isLocal && it.delegate == null }
    }

    init {
        for ((index,node) in nodes.withIndex()) if (node is QualifiedAccessNode) {
            val variable = local(node.fir) ?: continue
            val source = node.fir.source?.psi as? KtExpression ?: continue
            reads[source] = FlowValue.Read(slot(variable),index)
        }
    }

    fun read(expression: KtExpression) = reads[expression]
    fun returns(tail: KtExpression) = graph?.returnValues(tail) ?: emptyList()

    fun <T: Any> connect(
        value: (KtExpression?) -> FlowValue<T>, checkStorage: (String, Set<T>) -> Unit
    ): OriginFlow<T> {
        val order = nodes.withIndex().associate { it.value to it.index }
        val inferred = mutableMapOf<Int,String>()
        // A write in a closure is not an ordinary predecessor of its caller.
        // Keep all known candidates but never assume the closure ran exactly once.
        val captures = mutableMapOf<Int,MutableList<FlowValue<T>>>()
        val nested = ArrayDeque(invocations.deferred)
        val seen = mutableSetOf<ControlFlowGraph>()
        while (nested.isNotEmpty()) {
            val child = nested.removeLast()
            if (!seen.add(child)) continue
            nested.addAll(child.subGraphs)
            for (node in child.nodes) if (node is VariableAssignmentNode && !node.isDead) {
                val target = local(node.fir.lValue as? FirQualifiedAccessExpression) ?: continue
                val index = slots[target] ?: continue
                captures.getOrPut(index) { mutableListOf(FlowValue.Unknown) }
                    .add(value(node.fir.rValue.source?.psi as? KtExpression))
            }
        }
        val points = nodes.map { node ->
            val predecessors = invocations.predecessor(node)?.let { listOfNotNull(order[it]) }
                ?: node.previousNodes.mapNotNull { previous ->
                val edge = node.edgeFrom(previous).kind
                if (edge.usedInCfa && !edge.isDead) order[previous] else null
            }
            val store = when (node) {
                is VariableDeclarationExitNode -> {
                    val property = node.fir
                    val declaration = property.source?.psi as? KtProperty
                    if (property.isLocal && declaration != null && property.delegate == null) {
                        val slot = slot(property)
                        if (declaration.isVar && declaration.typeReference == null && declaration.initializer != null)
                            inferred[slot] = property.name.asString()
                        FlowStore(slot,value(declaration.initializer))
                    } else null
                }
                is VariableAssignmentNode -> {
                    val assignment = node.fir
                    local(assignment.lValue as? FirQualifiedAccessExpression)?.let {
                        FlowStore(slot(it),value(assignment.rValue.source?.psi as? KtExpression))
                    }
                }
                else -> null
            }
            val captured = store?.let { captures[it.slot] }
            val write = if (store == null || captured == null) store
                else store.copy(value=FlowValue.Choice(captured + store.value))
            FlowPoint(predecessors,write)
        }
        val flow = OriginFlow(points)
        // A reaching write replaces a value but cannot change the inferred
        // type of a local. Check the storage contract separately from reads.
        if (inferred.isNotEmpty()) {
            val stores = points.mapNotNull { it.store }.groupBy { it.slot }
            for ((slot,name) in inferred) {
                val writes = stores.getValue(slot)
                if (writes.size > 1) checkStorage(name,
                    flow.origins(FlowValue.Choice(writes.map { it.value })).candidates)
            }
        }
        return flow
    }

    companion object {
        context(session: KaSession)
        fun of(owner: KtNamedFunction?): KotlinFlow {
            if (owner == null) return KotlinFlow(null)
            val facade = session.useSiteModule.getResolutionFacade(owner.project)
            val function = owner.resolveToFirSymbol(facade,FirResolvePhase.BODY_RESOLVE).fir as? FirNamedFunction
            val graph = function?.controlFlowGraphReference?.controlFlowGraph
            return KotlinFlow(graph)
        }
    }
}
