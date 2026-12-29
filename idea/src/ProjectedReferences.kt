@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)

package dev.kjs.query

import com.intellij.psi.util.PsiTreeUtil
import dev.evilkt.kmr.compiler.UsageRole
import org.jetbrains.kotlin.analysis.api.components.resolveToCall
import org.jetbrains.kotlin.analysis.api.resolution.singleFunctionCallOrNull
import org.jetbrains.kotlin.analysis.api.resolution.singleVariableAccessCall
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.psi.*

internal data class ProjectedReturn(
    val key: ExportKey, val source: String, val function: String,
    val projection: String, val form: UsageForm
)

/** Join detached TS return facts to K2-resolved Kotlin calls in a read action.
 * Keep the declaration handle in the analysis session. The generated bridge
 * identifies a function, never the origin of a synthetic property. */
internal fun projectedReferences(
    file: KtFile, returns: List<ProjectedReturn>, bridges: Map<String,String>
): List<SourceUse> {
    val byName = returns.groupBy { it.key.name }
    val candidates = PsiTreeUtil.findChildrenOfType(file,KtQualifiedExpression::class.java)
        .filter { (it.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() in byName }
    if (candidates.isEmpty()) return emptyList()
    return analyze(file) {
        fun source(expression: KtExpression): KtCallExpression? {
            val value = KtPsiUtil.deparenthesize(expression) ?: return null
            if (value is KtCallExpression) return value
            if (value !is KtNameReferenceExpression) return null
            val variable = value.resolveToCall()?.singleVariableAccessCall()?.signature?.symbol?.psi as? KtProperty
                ?: return null
            if (!variable.isLocal || variable.isVar || variable.typeReference != null || variable.hasDelegate()) return null
            return variable.initializer?.let(KtPsiUtil::deparenthesize) as? KtCallExpression
        }
        buildList {
            for (expression in candidates) {
                val name = expression.selectorExpression as KtNameReferenceExpression
                val call = source(expression.receiverExpression) ?: continue
                val target = call.resolveToCall()?.singleFunctionCallOrNull()?.signature?.symbol?.psi as? KtNamedFunction
                    ?: continue
                val bridge = bridges[target.containingFile.virtualFile?.path] ?: continue
                for (member in byName.getValue(name.getReferencedName())) {
                    if (member.source != bridge || member.function != target.name) continue
                    val token = name.getReferencedNameElement().textRange
                    add(SourceUse(member.key,file.virtualFile.path,token.startOffset,token.endOffset,
                        member.form,member.projection,UsageRole.READ))
                }
            }
        }
    }
}
