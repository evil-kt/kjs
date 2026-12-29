@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)

package dev.kjs.query

import com.intellij.openapi.progress.ProgressManager
import com.intellij.psi.util.PsiTreeUtil
import dev.evilkt.kmr.compiler.*
import dev.evilkt.kmr.type.SymbolId
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.components.resolveToCall
import org.jetbrains.kotlin.analysis.api.resolution.singleFunctionCallOrNull
import org.jetbrains.kotlin.analysis.api.resolution.singleVariableAccessCall
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

internal data class ProjectedReturn(
    val key: ExportKey, val source: String, val function: String,
    val projection: String, val form: UsageForm
)

private typealias Members = List<ProjectedReturn>
private typealias Value = FlowValue<Members>

internal class ProjectionFacts {
    val dependencies = mutableSetOf<String>()
    val conflicts = mutableMapOf<SymbolId,String>()

    fun storage(file: String, variable: String, inputs: Set<Members>) {
        for ((member, refs) in inputs.flatten().groupBy { it.key.name }) {
            val roots = refs.distinctBy { it.key.symbol() }
            if (roots.size <= 1) continue
            val owners = roots.joinToString { it.key.owner + "." + member }
            for (root in roots) conflicts[root.key.symbol()] =
                "Inferred type of '$variable' in $file depends on matching properties: $owners. " +
                    "Separate these values before renaming."
        }
    }
}

/** One reader per K2 read action. Only detached call summaries enter KMR. */
private class ProjectionReader(
    returns: Members, val bridges: Map<String,String>, val forwarders: Set<Pair<String,String>>,
    val sources: Set<String>, val facts: ProjectionFacts
) {
    private val byCallee = returns.groupBy { it.source to it.function }
    private val summaries = mutableMapOf<KtNamedFunction, FlowSummary<Members>?>()

    // Only summarize source bodies whose result is structurally visible.
    // Side-effecting statement lists, open dispatch, recursion and compiled
    // code without a body cannot establish a forwarding proof.
    context(_: KaSession)
    private fun summary(fn: KtNamedFunction): FlowSummary<Members>? {
        if (fn in summaries) return summaries[fn]
        summaries[fn] = null
        val path = fn.containingKtFile.virtualFile?.path ?: return null
        if (path !in sources) return null
        facts.dependencies.add(path)
        if ((!fn.isTopLevel && !fn.isLocal) || fn.receiverTypeReference != null ||
            fn.valueParameters.any { it.isVarArg }) return null
        val body = fn.bodyExpression ?: return null
        val scope = Body(fn,KotlinFlow.of(fn))
        val results = if (fn.hasBlockBody()) {
            val lines = (body as? KtBlockExpression)?.statements.orEmpty()
            if (lines.dropLast(1).any {
                    when (it) {
                        is KtProperty -> it.isVar || it.hasDelegate()
                        is KtIfExpression -> it.then !is KtReturnExpression || it.`else` != null
                        else -> true
                    }
                }) return null
            scope.cfg.returns(lines.lastOrNull() as? KtReturnExpression ?: return null)
        } else listOf(body)
        val value = FlowValue.Choice(results.map { scope.source(it) })
        return scope.connect().summarize(value).also { summaries[fn] = it }
    }

    inner class Body(private val owner: KtNamedFunction?, val cfg: KotlinFlow) {
        private val cache = mutableMapOf<KtExpression,Value>()

        context(_: KaSession)
        fun connect() = cfg.connect({ source(it) }) { variable, inputs ->
            facts.storage(owner?.containingFile?.name.orEmpty(),variable,inputs)
        }

        context(_: KaSession)
        fun source(expression: KtExpression?): Value {
            val value = expression?.let(KtPsiUtil::deparenthesize) ?: return FlowValue.Unknown
            cache[value]?.let { return it }
            cache[value] = FlowValue.Unknown
            val result = cfg.invocations.value(value)?.let { paths -> FlowValue.Choice(paths.map { source(it) }) } ?: when (value) {
                is KtIfExpression -> alternatives(listOf(value.then,value.`else`))
                is KtWhenExpression -> alternatives(value.entries.map { it.expression })
                is KtNameReferenceExpression -> cfg.read(value) ?: reference(value)
                is KtCallExpression -> call(value)
                else -> FlowValue.Unknown
            }
            cache[value] = result
            return result
        }

        context(_: KaSession)
        private fun reference(value: KtNameReferenceExpression): Value {
            val symbol = value.resolveToCall()?.singleVariableAccessCall()?.signature?.symbol?.psi
            if (symbol is KtParameter && owner != null) {
                val index = owner.valueParameters.indexOf(symbol)
                if (index >= 0) return FlowValue.Parameter(index)
            }
            // Captured immutable locals can sit outside this function's CFG.
            val local = symbol as? KtProperty ?: return FlowValue.Unknown
            if (!local.isLocal || local.isVar || local.hasDelegate() || local.typeReference!=null) return FlowValue.Unknown
            return source(local.initializer)
        }

        context(_: KaSession)
        private fun alternatives(branches: List<KtExpression?>): Value {
            val results = branches.map { if (it is KtBlockExpression) it.statements.lastOrNull() else it }
                .filterNot { it is KtReturnExpression || it is KtThrowExpression ||
                    it is KtBreakExpression || it is KtContinueExpression }
            return FlowValue.Choice(results.map { source(it) })
        }

        context(_: KaSession)
        private fun call(value: KtCallExpression): Value {
            val resolved = value.resolveToCall()?.singleFunctionCallOrNull() ?: return FlowValue.Unknown
            val target = resolved.signature.symbol.psi as? KtNamedFunction ?: return FlowValue.Unknown
            val bridge = bridges[target.containingFile.virtualFile?.path]
            if (bridge != null) {
                val callee = bridge to (target.name ?: return FlowValue.Unknown)
                byCallee[callee]?.let { return FlowValue.Source(it) }
                if (callee !in forwarders) return FlowValue.Unknown
                return source(value.valueArguments.singleOrNull()?.getArgumentExpression())
            }
            val summary = summary(target) ?: return FlowValue.Unknown
            val args = MutableList<Value>(target.valueParameters.size) { FlowValue.Unknown }
            for ((argument, parameter) in resolved.valueArgumentMapping) {
                val position = target.valueParameters.indexOf(parameter.symbol.psi)
                if (position in summary.parameters) args[position] = source(argument)
            }
            return summary.bind(args)
        }
    }
}

/** Resolve callees inside this read action. No PSI or FIR object enters the KMR snapshot. */
internal fun projectedReferences(
    file: KtFile, returns: Members, bridges: Map<String,String>,
    forwarders: Set<Pair<String,String>>, facts: ProjectionFacts, sources: Set<String>
): List<SourceUse> {
    val names = returns.mapTo(mutableSetOf()) { it.key.name }
    val candidates = PsiTreeUtil.findChildrenOfType(file,KtNameReferenceExpression::class.java)
        .filter { it.getReferencedName() in names }
        .groupByTo(linkedMapOf()) { it.getParentOfType<KtNamedFunction>(true) }
    for (local in PsiTreeUtil.findChildrenOfType(file,KtProperty::class.java)) {
        if (local.isLocal && local.isVar && local.typeReference == null)
            candidates.getOrPut(local.getParentOfType<KtNamedFunction>(true)) { mutableListOf() }
    }
    if (candidates.isEmpty()) return emptyList()
    return analyze(file) {
        val reader = ProjectionReader(returns,bridges,forwarders,sources,facts)
        buildList {
            for ((owner, expressions) in candidates) {
                ProgressManager.checkCanceled()
                val scope = reader.Body(owner,KotlinFlow.of(owner))
                val flow = scope.connect()
                for (selector in expressions) {
                    val expression = selector.parent as? KtQualifiedExpression
                    val receiver = if (expression?.selectorExpression == selector) expression.receiverExpression
                        else scope.cfg.invocations.receiver(selector) ?: continue
                    val trace = flow.origins(scope.source(receiver))
                    val name = selector.getReferencedName()
                    val matches = trace.candidates.map { path -> path.filter { it.key.name == name } }
                    val members = matches.flatten()
                    if (members.isEmpty()) continue
                    val roots = members.distinctBy { it.key.symbol() }
                    val certain = trace.complete && matches.none { it.isEmpty() } && roots.size == 1 &&
                        members.all { it.form == UsageForm.DIRECT }
                    val ids = members.map { it.projection }.distinct().sorted()
                    val projection = ids.singleOrNull() ?: ids.joinToString(",", "join:")
                    val token = selector.getReferencedNameElement().textRange
                    for (member in roots) add(SourceUse(member.key,file.virtualFile.path,
                        token.startOffset,token.endOffset,if (certain) UsageForm.DIRECT else UsageForm.UNCERTAIN,
                        projection,UsageRole.READ))
                }
            }
        }
    }
}
