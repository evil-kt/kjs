@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class,
    org.jetbrains.kotlin.analysis.api.KaImplementationDetail::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)

package dev.kjs.query

import dev.evilkt.kmr.compiler.*
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.low.level.api.fir.api.getResolutionFacade
import org.jetbrains.kotlin.analysis.low.level.api.fir.api.resolveToFirSymbol
import org.jetbrains.kotlin.fir.declarations.FirNamedFunction
import org.jetbrains.kotlin.fir.declarations.FirProperty
import org.jetbrains.kotlin.fir.declarations.FirAnonymousFunction
import org.jetbrains.kotlin.fir.declarations.FirValueParameter
import org.jetbrains.kotlin.fir.declarations.FirResolvePhase
import org.jetbrains.kotlin.fir.expressions.FirQualifiedAccessExpression
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.resolve.dfa.controlFlowGraph
import org.jetbrains.kotlin.fir.resolve.dfa.cfg.*
import org.jetbrains.kotlin.psi
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtFunctionLiteral
import org.jetbrains.kotlin.psi.KtLambdaExpression

/** Captures share the lexical slot. Locals declared by a closure get a fresh
 * slot per invocation, even though K2 shares the declaration and CFG. */
internal class KotlinFlow private constructor(val invocations: InvocationFlows) {
    private val slots = mutableMapOf<Pair<CallFrame,FirProperty>,Int>()
    private val reads = mutableMapOf<ValueSite,FlowValue.Read>()
    private val writes = mutableMapOf<Pair<CallFrame,KtProperty>,MutableList<ValueSite>>()

    private fun slot(frame: CallFrame, property: FirProperty): Int {
        val local = property.source?.psi as? KtProperty
        val owner = local?.let(frame::ownerOf) ?: frame
        return slots.getOrPut(owner to property) { slots.size }
    }
    private fun local(access: FirQualifiedAccessExpression?): FirProperty? {
        val target = (access?.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol?.fir
        return (target as? FirProperty)?.takeIf { it.isLocal && it.delegate == null }
    }

    init {
        for (frame in invocations.frames) {
            val graph = frame.graph ?: continue
            for ((index,node) in graph.nodes.withIndex()) {
                if (node.isDead) continue
                if (node is QualifiedAccessNode) {
                    val variable = local(node.fir) ?: continue
                    val source = node.fir.source?.psi as? KtExpression ?: continue
                    reads[ValueSite(source,frame)] = FlowValue.Read(slot(frame,variable),frame.layout!!.point(index))
                }
                if (node is VariableAssignmentNode) {
                    val variable = local(node.fir.lValue as? FirQualifiedAccessExpression) ?: continue
                    val declaration = variable.source?.psi as? KtProperty ?: continue
                    val value = node.fir.rValue.source?.psi as? KtExpression ?: continue
                    writes.getOrPut(frame.ownerOf(declaration) to declaration) { mutableListOf() }.add(ValueSite(value,frame))
                }
            }
        }
    }

    fun read(site: ValueSite) = reads[site]
    val bindings by lazy { BindingOrigins(listOfNotNull(invocations.root.graph)) }
    // Deferred callbacks have no inlined execution point. Bind their actual
    // parameter symbol (including implicit it), never its spelling.
    val callbackInputs by lazy {
        val inputs = mutableMapOf<KtExpression,Pair<KtLambdaExpression,Int>>()
        val graphs = ArrayDeque(invocations.deferred.map { it.second })
        val seen = mutableSetOf<ControlFlowGraph>()
        while (graphs.isNotEmpty()) {
            val graph = graphs.removeLast()
            if (!seen.add(graph)) continue
            graphs.addAll(graph.subGraphs)
            for (node in graph.nodes) {
                if (node !is QualifiedAccessNode || node.isDead) continue
                val ref = node.fir.calleeReference as? FirResolvedNamedReference ?: continue
                val parameter = ref.resolvedSymbol.fir as? FirValueParameter ?: continue
                val owner = parameter.containingDeclarationSymbol.fir as? FirAnonymousFunction ?: continue
                val literal = owner.source?.psi as? KtFunctionLiteral ?: continue
                val expression = node.fir.source?.psi as? KtExpression ?: continue
                inputs[expression] = (literal.parent as? KtLambdaExpression ?: continue) to owner.valueParameters.indexOf(parameter)
            }
        }
        inputs
    }
    fun writes(frame: CallFrame, variable: KtProperty) = writes[frame.ownerOf(variable) to variable].orEmpty()
    fun returns(tail: KtExpression) = invocations.root.graph?.returnValues(tail) ?: emptyList()

    fun <T: Any> connect(
        value: (KtExpression?,CallFrame) -> FlowValue<T>, checkStorage: (String, Set<T>) -> Unit
    ): OriginFlow<T> {
        val inferred = mutableMapOf<Int,String>()
        // Unproved execution order: preserve all candidate writes without
        // assuming any one of them was applied.
        val captures = mutableMapOf<Int,MutableList<FlowValue<T>>>()
        val nested = ArrayDeque(invocations.deferred)
        val seen = mutableSetOf<Pair<CallFrame,ControlFlowGraph>>()
        while (nested.isNotEmpty()) {
            val item = nested.removeLast()
            if (!seen.add(item)) continue
            val (frame,child) = item
            for (sub in child.subGraphs) nested.add(frame to sub)
            for (node in child.nodes) if (node is VariableAssignmentNode && !node.isDead) {
                val target = local(node.fir.lValue as? FirQualifiedAccessExpression) ?: continue
                val index = slot(frame,target)
                captures.getOrPut(index) { mutableListOf(FlowValue.Unknown) }
                    .add(value(node.fir.rValue.source?.psi as? KtExpression,frame))
            }
        }
        val stores = mutableMapOf<Int,FlowStore<T>>()
        for (frame in invocations.frames) {
            val graph = frame.graph ?: continue
            for ((index,node) in graph.nodes.withIndex()) {
                if (node.isDead) continue
                val store = when (node) {
                    is VariableDeclarationExitNode -> {
                        val property = node.fir
                        val declaration = property.source?.psi as? KtProperty ?: continue
                        if (!property.isLocal || property.delegate != null) continue
                        val slot = slot(frame,property)
                        if (declaration.isVar && declaration.typeReference==null && declaration.initializer!=null)
                            inferred[slot] = property.name.asString()
                        FlowStore(slot,value(declaration.initializer,frame))
                    }
                    is VariableAssignmentNode -> {
                        val variable = local(node.fir.lValue as? FirQualifiedAccessExpression) ?: continue
                        FlowStore(slot(frame,variable),value(node.fir.rValue.source?.psi as? KtExpression,frame))
                    }
                    else -> continue
                }
                val captured = captures[store.slot]
                stores[frame.layout!!.point(index)] = if (captured == null) store
                    else store.copy(value=FlowValue.Choice(captured + store.value))
            }
        }
        val flow = OriginFlow(invocations.layout.points(stores))
        if (inferred.isNotEmpty()) {
            val bySlot = stores.values.groupBy { it.slot }
            for ((slot,name) in inferred) {
                val writes = bySlot.getValue(slot)
                if (writes.size > 1 || slot in captures) checkStorage(name,
                    flow.origins(FlowValue.Choice(writes.map { it.value })).candidates)
            }
        }
        return flow
    }

    companion object {
        context(session: KaSession)
        fun of(owner: KtNamedFunction?, planner: CallbackPlanner): KotlinFlow {
            val graph = owner?.let {
                val facade = session.useSiteModule.getResolutionFacade(it.project)
                val function = it.resolveToFirSymbol(facade,FirResolvePhase.BODY_RESOLVE).fir as? FirNamedFunction
                function?.controlFlowGraphReference?.controlFlowGraph
            }
            return KotlinFlow(InvocationFlows(planner).also { it.build(graph) })
        }
    }
}
