@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)

package dev.kjs.query

import com.intellij.openapi.progress.ProgressManager
import com.intellij.psi.util.PsiTreeUtil
import dev.evilkt.kmr.compiler.FlowValue
import dev.evilkt.kmr.compiler.UsageRole
import dev.evilkt.kmr.type.SymbolId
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

private typealias Value = FlowValue<List<ProjectedReturn>>

internal class ProjectionFacts {
    val dependencies = mutableSetOf<String>()
    val conflicts = mutableMapOf<SymbolId,String>()
}

/** Resolve callees inside this read action. No PSI or FIR object enters the KMR snapshot. */
internal fun projectedReferences(
    file: KtFile, returns: List<ProjectedReturn>, bridges: Map<String,String>,
    forwarders: Set<Pair<String,String>>, facts: ProjectionFacts
): List<SourceUse> {
    val byCallee = returns.groupBy { it.source to it.function }
    val names = returns.mapTo(mutableSetOf()) { it.key.name }
    val candidates = PsiTreeUtil.findChildrenOfType(file,KtQualifiedExpression::class.java)
        .filter { (it.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() in names }
        .groupByTo(linkedMapOf()) { it.getParentOfType<KtNamedFunction>(true) }
    // Even a write with no later read can become ill-typed on rename.
    for (local in PsiTreeUtil.findChildrenOfType(file,KtProperty::class.java)) {
        if (local.isLocal && local.isVar && local.typeReference == null)
            candidates.getOrPut(local.getParentOfType<KtNamedFunction>(true)) { mutableListOf() }
    }
    if (candidates.isEmpty()) return emptyList()
    return analyze(file) {
        val proven = mutableMapOf<KtNamedFunction,Boolean>()
        fun forwards(fn: KtNamedFunction): Boolean {
            val source = fn.containingKtFile.virtualFile?.path ?: return false
            facts.dependencies.add(source)
            if ((!fn.isTopLevel && !fn.isLocal) || fn.receiverTypeReference != null || fn.typeParameters.size != 1) return false
            val parameter = fn.valueParameters.singleOrNull() ?: return false
            if (parameter.isVarArg || parameter.hasDefaultValue() ||
                parameter.typeReference?.text != fn.typeParameters.single().name) return false
            val body = fn.bodyExpression ?: return false
            val returned = if (fn.hasBlockBody()) {
                val statement = (body as? KtBlockExpression)?.statements?.singleOrNull()
                (statement as? KtReturnExpression)?.returnedExpression ?: return false
            } else body
            val ref = KtPsiUtil.deparenthesize(returned) as? KtNameReferenceExpression ?: return false
            return ref.resolveToCall()?.singleVariableAccessCall()?.signature?.symbol?.psi == parameter
        }

        buildList {
            for ((owner, expressions) in candidates) {
                ProgressManager.checkCanceled()
                val cfg = KotlinFlow.of(owner)
                val visiting = mutableSetOf<KtProperty>()
                fun source(expression: KtExpression?): Value {
                    val value = expression?.let(KtPsiUtil::deparenthesize) ?: return FlowValue.Unknown
                    fun alternatives(branches: List<KtExpression?>): Value {
                        val results = branches.map { if (it is KtBlockExpression) it.statements.lastOrNull() else it }
                            .filterNot { it is KtReturnExpression || it is KtThrowExpression ||
                                it is KtBreakExpression || it is KtContinueExpression }
                        return FlowValue.Choice(results.map(::source))
                    }
                    return when (value) {
                        is KtIfExpression -> alternatives(listOf(value.then,value.`else`))
                        is KtWhenExpression -> alternatives(value.entries.map { it.expression })
                        is KtNameReferenceExpression -> {
                            cfg.read(value)?.let { return it }
                            // Captured immutable locals can sit outside this function's CFG.
                            val local = value.resolveToCall()?.singleVariableAccessCall()?.signature?.symbol?.psi
                                as? KtProperty ?: return FlowValue.Unknown
                            if (!local.isLocal || local.isVar || local.hasDelegate() || local.typeReference!=null ||
                                !visiting.add(local)) return FlowValue.Unknown
                            try { source(local.initializer) } finally { visiting.remove(local) }
                        }
                        is KtCallExpression -> {
                            val target = value.resolveToCall()?.singleFunctionCallOrNull()?.signature?.symbol?.psi
                                as? KtNamedFunction ?: return FlowValue.Unknown
                            val bridge = bridges[target.containingFile.virtualFile?.path]
                            if (bridge != null) {
                                val callee = bridge to (target.name ?: return FlowValue.Unknown)
                                byCallee[callee]?.let { return FlowValue.Source(it) }
                                if (callee !in forwarders) return FlowValue.Unknown
                            } else if (!proven.getOrPut(target) { forwards(target) }) return FlowValue.Unknown
                            source(value.valueArguments.singleOrNull()?.getArgumentExpression())
                        }
                        else -> FlowValue.Unknown
                    }
                }
                val flow = cfg.connect(::source) { variable, inputs ->
                    for ((member, refs) in inputs.flatten().groupBy { it.key.name }) {
                        val roots = refs.distinctBy { it.key.symbol() }
                        if (roots.size <= 1) continue
                        val owners = roots.joinToString { it.key.owner + "." + member }
                        for (root in roots) facts.conflicts[root.key.symbol()] =
                            "Inferred type of '$variable' in ${file.name} depends on matching properties: $owners. " +
                                "Separate these values before renaming."
                    }
                }
                for (expression in expressions) {
                    val selector = expression.selectorExpression as KtNameReferenceExpression
                    val name = selector.getReferencedName()
                    val trace = flow.origins(source(expression.receiverExpression))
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
                        token.startOffset, token.endOffset, if (certain) UsageForm.DIRECT else UsageForm.UNCERTAIN,
                        projection,UsageRole.READ))
                }
            }
        }
    }
}
