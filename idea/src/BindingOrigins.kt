@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)
package dev.kjs.query

import org.jetbrains.kotlin.fir.declarations.FirDeclarationOrigin
import org.jetbrains.kotlin.fir.expressions.FirFunctionCall
import org.jetbrains.kotlin.fir.expressions.FirWrappedArgumentExpression
import org.jetbrains.kotlin.fir.expressions.impl.FirResolvedArgumentList
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.resolve.dfa.cfg.ControlFlowGraph
import org.jetbrains.kotlin.fir.resolve.dfa.cfg.FunctionCallExitNode
import org.jetbrains.kotlin.psi
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtStringTemplateExpression

/** Follow type parameters in the selected plugin contract. The same component
 * and the same structural row may have independent origins at each invocation.
 * Only direct arguments and array element positions establish a witness. */
internal class BindingOrigins(roots: List<ControlFlowGraph>) {
    private class Input(val type: TsType, val witnesses: Map<String,List<Route>>)
    private val functions = mutableMapOf<KtLambdaExpression,Input>()
    val keys = mutableMapOf<KtStringTemplateExpression,List<Route>>()
    val names = mutableMapOf<KtExpression,Pair<KtExpression,String>>()

    init {
        val graphs = ArrayDeque(roots)
        val seen = mutableSetOf<ControlFlowGraph>()
        while (graphs.isNotEmpty()) {
            val graph = graphs.removeLast()
            if (!seen.add(graph)) continue
            graphs.addAll(graph.subGraphs)
            for (node in graph.nodes) {
                if (node !is FunctionCallExitNode || node.isDead) continue
                val call = node.fir as? FirFunctionCall ?: continue
                val symbol = (call.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol ?: continue
                val key = (symbol.fir.origin as? FirDeclarationOrigin.Plugin)?.key as? InvokeKey ?: continue
                val binding = key.binding
                val site = when (val psi=call.source?.psi) {
                    is KtQualifiedExpression -> psi.selectorExpression as? KtCallExpression
                    else -> psi as? KtCallExpression
                }
                if (site!=null) for (arg in site.valueArguments) {
                    val name = arg.getArgumentName()?.referenceExpression ?: continue
                    names[name] = (site.calleeExpression ?: continue) to binding.operation
                }
                if (binding.generics.isEmpty()) continue
                val args = call.argumentList as? FirResolvedArgumentList ?: continue
                val supplied = args.mapping.entries.associate { (argument,parameter) ->
                    val value = (argument as? FirWrappedArgumentExpression)?.expression ?: argument
                    parameter.name.asString() to (value.source?.psi as? KtExpression)
                }
                val witnesses = mutableMapOf<String,MutableList<Route>>()
                for (parameter in binding.parameters) {
                    if (parameter.text !in supplied) continue
                    val value = supplied[parameter.text]
                    val type = parameter.only
                    val element = type.kind in setOf("readonlyArray","array")
                    val variable = if (element) type.parts.singleOrNull() ?: continue else type
                    if (variable.kind!="param") continue
                    witnesses.getOrPut(variable.text) { mutableListOf() }
                        .add(Route(value,if (element) listOf(Access.Element) else emptyList()))
                }
                if (witnesses.isEmpty()) continue
                for (parameter in binding.parameters) {
                    val argument = supplied[parameter.text] ?: continue
                    val type = parameter.only
                    if (type.kind=="keys" && argument is KtStringTemplateExpression) {
                        val variable = type.parts.singleOrNull()?.takeIf { it.kind=="param" } ?: continue
                        keys[argument] = witnesses[variable.text] ?: continue
                    }
                    if (type.kind=="function" && argument is KtLambdaExpression)
                        functions[argument] = Input(type,witnesses)
                }
            }
        }
    }

    fun parameter(lambda: KtLambdaExpression, index: Int, path: AccessPath): List<Route>? {
        val input = functions[lambda] ?: return null
        if (index !in 0 until input.type.parts.lastIndex) return null
        var type = input.type[index]
        var rest = path
        while (type.kind!="param") {
            if (type.kind=="nullable") {
                type=type.only
                continue
            }
            type = when (val next=rest.firstOrNull() ?: return null) {
                is Access.Field -> if (type.kind=="record")
                    type.parts.singleOrNull { it.text==next.name }?.parts?.firstOrNull() ?: return null else return null
                Access.Element -> if (type.kind in setOf("array","readonlyArray")) type[0] else return null
            }
            rest=rest.drop(1)
        }
        return input.witnesses[type.text]?.map { Route(it.expression,it.path+rest) }
    }
}
