@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
@file:Suppress("INVISIBLE_MEMBER","INVISIBLE_REFERENCE")
package dev.kjs.query

import com.intellij.lang.annotation.*
import org.jetbrains.kotlin.analysis.api.components.KaDiagnosticCheckerFilter
import org.jetbrains.kotlin.analysis.api.components.collectDiagnostics
import org.jetbrains.kotlin.analysis.api.diagnostics.KaDiagnosticWithPsi
import org.jetbrains.kotlin.analysis.api.diagnostics.KaSeverity
import org.jetbrains.kotlin.analysis.api.fir.diagnostics.KaFirDiagnostic
import org.jetbrains.kotlin.analysis.api.fir.types.KaFirType
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.analysis.api.types.KaType
import org.jetbrains.kotlin.fir.types.ConeKotlinType
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.toKtPsiSourceElement

// Leave the original K2 diagnostics, ranges and quick fixes intact. The
// companion annotation only carries information owned by this project.
internal fun KaDiagnosticWithPsi<*>.projectionHint():String? {
    fun KaType?.cone()=(this as? KaFirType)?.coneType
    val where=psi.toKtPsiSourceElement().diagnosticPath(
        initializer=factoryName=="INITIALIZER_TYPE_MISMATCH",assignment=factoryName=="ASSIGNMENT_TYPE_MISMATCH")
    val message=when (this) {
        is KaFirDiagnostic.UnresolvedReference -> {
            val receiver=receiverType.cone() ?: return null
            if (!receiver.isProjected()) return null
            "Unknown property $reference on "+receiver.diagnosticName()
        }
        is KaFirDiagnostic.AssignmentTypeMismatch -> mismatch(expectedType.cone(),actualType.cone())
        is KaFirDiagnostic.InitializerTypeMismatch -> mismatch(expectedType.cone(),actualType.cone())
        is KaFirDiagnostic.ArgumentTypeMismatch -> mismatch(expectedType.cone(),actualType.cone())
        else -> null
    } ?: return null
    return "TypeScript · "+message+(where?.let { " [$it]" } ?: "")
}

private fun mismatch(expected:ConeKotlinType?,actual:ConeKotlinType?):String? {
    if (expected==null || actual==null || !expected.isProjected() && !actual.isProjected()) return null
    val left=expected.attributes[TsView::class]
    val right=actual.attributes[TsView::class]
    val diff=if (left!=null && right!=null) fieldMismatch(left,right) else null
    return "Expected ${expected.diagnosticName()}, actual ${actual.diagnosticName()}"+(diff?.let { ". $it" } ?: "")
}

class ProjectionHints:Annotator {
    override fun annotate(element:com.intellij.psi.PsiElement,holder:AnnotationHolder) {
        if (element !is KtFile) return
        val sync=element.project.getServiceIfCreated(ProjectSync::class.java) ?: return
        if (!sync.hasProjections(element.virtualFile?.path ?: return)) return
        analyze(element) {
            for (d in element.collectDiagnostics(KaDiagnosticCheckerFilter.ONLY_COMMON_CHECKERS)) {
                if (d.severity!=KaSeverity.ERROR) continue
                val hint=d.projectionHint() ?: continue
                val range=d.textRanges.firstOrNull() ?: continue
                holder.newAnnotation(HighlightSeverity.INFORMATION,hint).range(range).create()
            }
        }
    }
}
