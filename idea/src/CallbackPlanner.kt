@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
package dev.kjs.query

import com.intellij.openapi.progress.ProgressManager
import com.intellij.psi.PsiElement
import com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.components.resolveToCall
import org.jetbrains.kotlin.analysis.api.resolution.singleFunctionCallOrNull
import org.jetbrains.kotlin.idea.references.mainReference
import org.jetbrains.kotlin.psi.*

/** A callback may be handed back for later execution. Keep the actual argument
 * sites of a factory call separate from the mutable cells read on invocation. */
internal sealed interface Callback {
    data class Local(val literal: KtLambdaExpression, val lexical: CallFrame) : Callback
    data class Saved(val input: ValueSite) : Callback
    data class Bound(val callback: Callback, val arguments: List<ValueSite>) : Callback
}

internal data class Invocation(val callback: Callback, val arguments: List<ValueSite>)

/** Recognize a small, proved subset of higher-order source functions. Call sites
 * are mapped by K2, not by helper name, argument spelling or a function type. */
internal class CallbackPlanner(private val sources: Set<String>, private val facts: ProjectionFacts) {
    private sealed interface Step {
        data class Call(val parameter: Int, val arguments: List<Int>) : Step
        data class Return(val parameter: Int) : Step
        data class Later(val result: Step) : Step
    }

    /** Forwarding a callback through another helper substitutes parameter
     * positions, including named arguments. Effects keep their original order. */
    private fun Step.forward(positions: Map<Int,Int>): Step? {
        return when (this) {
            is Step.Return -> Step.Return(positions[parameter] ?: return null)
            is Step.Call -> Step.Call(positions[parameter] ?: return null,
                arguments.map { positions[it] ?: return null })
            is Step.Later -> Step.Later(result.forward(positions) ?: return null)
        }
    }
    private data class Resolved(val steps: List<Step>, val args: Map<Int, ValueSite>)

    private val summaries = mutableMapOf<KtNamedFunction,List<Step>?>()
    private val known = mutableSetOf<KtNameReferenceExpression>()
    private val holders = mutableMapOf<Callback.Local,MutableSet<KtProperty>>()
    private val references = mutableMapOf<PsiElement,Map<String,List<KtNameReferenceExpression>>>()

    context(_: KaSession)
    private fun inspect(fn: KtNamedFunction): List<Step>? {
        val file = fn.containingKtFile.virtualFile?.path ?: return null
        if (file !in sources || (!fn.isLocal && !fn.isTopLevel) || fn.receiverTypeReference != null) return null
        facts.dependencies.add(file)
        if (fn.valueParameters.isEmpty() || fn.valueParameters.any { it.isVarArg || it.hasDefaultValue() }) return null
        val body = fn.bodyExpression ?: return null
        fun index(expr: KtExpression?): Int? {
            val ref = expr as? KtNameReferenceExpression ?: return null
            val param = ref.mainReference.resolve() as? KtParameter ?: return null
            return fn.valueParameters.indexOf(param).takeIf { it >= 0 }
        }
        fun sequence(expr: KtExpression?): List<Step>? {
            val expression = expr?.let(KtPsiUtil::deparenthesize) ?: return null
            index(expression)?.let { return listOf(Step.Return(it)) }
            if (expression is KtLambdaExpression && expression.valueParameters.isEmpty()) {
                val result = sequence(expression.bodyExpression?.statements?.singleOrNull())?.singleOrNull() ?: return null
                return listOf(Step.Later(result))
            }
            val dot = expression as? KtDotQualifiedExpression
            val call = (dot?.selectorExpression ?: expression) as? KtCallExpression ?: return null
            val resolved = call.resolveToCall()?.singleFunctionCallOrNull() ?: return null
            val symbol = resolved.signature.symbol
            if (symbol.callableId?.asSingleFqName()?.asString()?.matches(functionInvoke) == true) {
                return listOf(Step.Call(index(dot?.receiverExpression ?: call.calleeExpression) ?: return null,
                    call.valueArguments.map { index(it.getArgumentExpression()) ?: return null }))
            }
            val helper = symbol.psi as? KtNamedFunction ?: return null
            val positions = resolved.valueArgumentMapping.entries.associate { (arg,param) ->
                helper.valueParameters.indexOf(param.symbol.psi) to (index(arg) ?: return null)
            }
            if (positions.isEmpty() || positions.size != helper.valueParameters.size) return null
            return steps(helper)?.map { it.forward(positions) ?: return null }
        }
        if (!fn.hasBlockBody()) return sequence(body)
        val lines = (body as? KtBlockExpression)?.statements.orEmpty()
        if (lines.isEmpty()) return null
        val result = mutableListOf<Step>()
        for ((i,line) in lines.withIndex()) {
            val last = i == lines.lastIndex
            val expression = if (last && line is KtReturnExpression) line.returnedExpression else line
            val selected = sequence(expression) ?: return null
            if (!last && selected.any { it !is Step.Call }) return null
            if (result.size + selected.size > 256) return null
            result.addAll(selected)
        }
        return result
    }

    context(_: KaSession)
    private fun steps(fn: KtNamedFunction): List<Step>? {
        if (fn in summaries) return summaries[fn]
        ProgressManager.checkCanceled()
        summaries[fn] = null // a recursive forwarding chain is not a proof
        return inspect(fn).also { summaries[fn] = it }
    }

    // Skip the extra K2 argument mapping for ordinary calls. The source is
    // taken from the resolved FIR symbol, including for imported aliases.
    context(_: KaSession)
    fun mayInvoke(fn: KtNamedFunction): Boolean = steps(fn)?.all { it is Step.Call } == true

    context(_: KaSession)
    private fun resolve(site: ValueSite): Resolved? {
        val call = site.expression as? KtCallExpression ?: return null
        val resolved = call.resolveToCall()?.singleFunctionCallOrNull() ?: return null
        val fn = resolved.signature.symbol.psi as? KtNamedFunction ?: return null
        val steps = steps(fn) ?: return null
        val args = resolved.valueArgumentMapping.entries.associate { (expr,param) ->
            fn.valueParameters.indexOf(param.symbol.psi) to ValueSite(expr,site.frame)
        }
        return Resolved(steps,args)
    }

    context(_: KaSession)
    fun plan(
        call: KtCallExpression, frame: CallFrame, input: ValueSite?, direct: Boolean, scope: Boolean,
        available: (Callback.Local) -> Boolean
    ): List<Invocation> {
        // An unsuccessful proof never consumes a reference: an unaccounted use
        // can hand the closure to unknown code.
        val refs = mutableMapOf<KtNameReferenceExpression,KtProperty>()
        val active = mutableSetOf<KtExpression>()
        fun callback(input: ValueSite): Callback? {
            ProgressManager.checkCanceled()
            val expr = KtPsiUtil.deparenthesize(input.expression) ?: return null
            if (!active.add(expr)) return null
            try {
                return when (expr) {
                    is KtLambdaExpression -> Callback.Local(expr,input.frame)
                    is KtNameReferenceExpression -> {
                        val local = expr.mainReference.resolve() as? KtProperty ?: return null
                        if (!local.isLocal || local.isVar || local.hasDelegate()) return null
                        refs[expr] = local
                        val value = local.initializer ?: return null
                        callback(ValueSite(value,input.frame.ownerOf(value)))
                    }
                    is KtCallExpression -> {
                        val (steps,args) = resolve(ValueSite(expr,input.frame)) ?: return null
                        when (val step = steps.singleOrNull()) {
                            is Step.Return -> callback(args[step.parameter] ?: return null)
                            is Step.Later -> when (val result = step.result) {
                                is Step.Return -> Callback.Saved(args[result.parameter] ?: return null)
                                is Step.Call -> Callback.Bound(callback(args[result.parameter] ?: return null) ?: return null,
                                    result.arguments.map { args[it] ?: return null })
                                else -> null
                            }
                            else -> null
                        }
                    }
                    else -> null
                }
            } finally { active.remove(expr) }
        }
        val calls = if (scope) {
            val argument = call.valueArguments.singleOrNull()?.getArgumentExpression() ?: return emptyList()
            val fn = callback(ValueSite(argument,frame)) ?: return emptyList()
            listOf(Invocation(fn,listOfNotNull(input)))
        } else if (direct) {
            val target = input?.expression ?: call.calleeExpression ?: return emptyList()
            val fn = callback(ValueSite(target,frame)) ?: return emptyList()
            listOf(Invocation(fn,call.valueArguments.map { ValueSite(it.getArgumentExpression() ?: return emptyList(),frame) }))
        } else {
            val (steps,args) = resolve(ValueSite(call,frame)) ?: return emptyList()
            steps.map { step ->
                if (step !is Step.Call) return emptyList()
                val fn = callback(args[step.parameter] ?: return emptyList()) ?: return emptyList()
                Invocation(fn,step.arguments.map { args[it] ?: return emptyList() })
            }
        }
        // A chain of returned wrappers binds arguments at each factory site.
        // Validate the whole sequence before marking any reference as handled.
        val expanded = calls.map { invocation ->
            var next = invocation
            while (true) {
                val bound = next.callback as? Callback.Bound ?: break
                next = Invocation(bound.callback,bound.arguments)
            }
            val local = next.callback as? Callback.Local
            if (local != null && !available(local)) return emptyList()
            next
        }
        known.addAll(refs.keys)
        for (invocation in expanded) {
            val local = invocation.callback as? Callback.Local ?: continue
            holders.getOrPut(local) { mutableSetOf() }.addAll(refs.values)
        }
        return expanded
    }

    fun escapes(lambda: Callback.Local): Boolean {
        for (property in holders[lambda].orEmpty()) {
            val body = property.parent ?: return true
            val byName = references.getOrPut(body) {
                PsiTreeUtil.findChildrenOfType(body,KtNameReferenceExpression::class.java).groupBy { it.getReferencedName() }
            }
            for (ref in byName[property.name].orEmpty()) {
                if (ref in known) continue
                if (ref.mainReference.resolve() == property) return true
            }
        }
        return false
    }

    companion object {
        val functionInvoke = Regex("""kotlin\.Function[0-9]+\.invoke""")
    }
}
