@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
package dev.kjs.query

import com.intellij.codeInsight.completion.CompletionContributor
import com.intellij.codeInsight.navigation.actions.GotoDeclarationHandler
import com.intellij.openapi.editor.Editor
import com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.idea.references.mainReference
import com.intellij.codeInsight.completion.CompletionParameters
import com.intellij.codeInsight.completion.CompletionResultSet
import com.intellij.codeInsight.highlighting.HighlightErrorFilter
import com.intellij.lang.annotation.AnnotationHolder
import com.intellij.lang.annotation.Annotator
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.lang.injection.MultiHostInjector
import com.intellij.lang.injection.MultiHostRegistrar
import com.intellij.openapi.util.TextRange
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.*
import org.jetbrains.kotlin.analysis.api.components.KaDiagnosticCheckerFilter
import org.jetbrains.kotlin.analysis.api.components.collectDiagnostics
import org.jetbrains.kotlin.analysis.api.diagnostics.KaSeverity
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.idea.KotlinLanguage
import org.jetbrains.kotlin.psi.*

private fun PsiFile.embedded():EmbeddedView? =
    project.getServiceIfCreated(ProjectSync::class.java)?.embedded?.get(this)

class EmbeddedKotlinInjector : MultiHostInjector {
    override fun elementsToInjectIn() = listOf(PsiLanguageInjectionHost::class.java)
    override fun getLanguagesToInject(registrar:MultiHostRegistrar, context:PsiElement) {
        val file = context.containingFile ?: return
        val view = file.embedded() ?: return
        if (view.regions.none { context.textRange.contains(it.start) }) return
        val places = view.regions.map { part ->
            val host = generateSequence(file.findElementAt(part.start)) { it.parent }
                .filterIsInstance<PsiLanguageInjectionHost>()
                .firstOrNull { it.isValidHost && it.textRange.endOffset >= part.end } ?: return
            val base = host.textRange.startOffset
            Triple(host,TextRange(part.start-base,part.end-base),part)
        }
        if (places.none { it.first === context }) return
        registrar.startInjecting(KotlinLanguage.INSTANCE)
        for ((host,range,part) in places) registrar.addPlace(part.prefix,part.suffix,host,range)
        registrar.doneInjecting()
    }
}

// K2 normally gives foreign injected fragments a synthetic context with no
// JS dependencies. Bind to the private expression generated for this module.
private fun contextualFragment(fragment:KtCodeFragment, original:PsiFile = fragment):KtBlockCodeFragment? {
    val project = fragment.project
    val host = InjectedLanguageManager.getInstance(project).getTopLevelFile(original)
    val view = host.embedded() ?: return null
    val vf = LocalFileSystem.getInstance().findFileByPath(view.anchor) ?: return null
    val file = PsiManager.getInstance(project).findFile(vf) as? KtFile ?: return null
    val anchor = file.declarations.filterIsInstance<KtNamedFunction>().singleOrNull()
        ?.bodyBlockExpression?.statements?.singleOrNull() ?: return null
    return KtPsiFactory(project).createBlockCodeFragment(fragment.text,anchor)
}

// Resolve against the module, then navigate to the matching declaration
// in the editable injected PSI, never to a temporary fragment.
class EmbeddedKotlinNavigation : GotoDeclarationHandler {
    override fun getGotoDeclarationTargets(sourceElement:PsiElement?,offset:Int,editor:Editor):Array<PsiElement>? {
        val original = sourceElement?.containingFile as? KtCodeFragment ?: return null
        val copy = contextualFragment(original) ?: return null
        val ref = PsiTreeUtil.getParentOfType(copy.findElementAt(offset),KtNameReferenceExpression::class.java,false) ?: return null
        val target = ref.mainReference.resolve() as? KtNamedDeclaration ?: return null
        if (target.containingFile !== copy) return arrayOf(target)
        val origin = PsiTreeUtil.getParentOfType(original.findElementAt(target.textOffset),KtNamedDeclaration::class.java,false)
            ?: return null
        return if (origin.textRange == target.textRange) arrayOf(origin) else null
    }
}

class EmbeddedKotlinCompletion : CompletionContributor() {
    override fun fillCompletionVariants(parameters:CompletionParameters, result:CompletionResultSet) {
        val copy = parameters.position.containingFile as? KtCodeFragment ?: return
        // Keep the dummy identifier, offsets and original editor. K2 needs a
        // real copy for its completion-specific dangling file resolution.
        val contextual = contextualFragment(copy,parameters.originalFile)?.copy() ?: return
        val position = contextual.findElementAt(parameters.position.textRange.startOffset) ?: return
        val updated = parameters.withPosition(position,parameters.offset)
        result.runRemainingContributors(updated) { result.passResult(it) }
    }
}

class EmbeddedKotlinAnnotator : Annotator {
    override fun annotate(element:PsiElement, holder:AnnotationHolder) {
        val host = element as? PsiFile ?: return
        if (host is KtFile) return
        val view = host.embedded() ?: return
        val offset = view.regions.first().start
        val manager = InjectedLanguageManager.getInstance(host.project)
        val fragment = manager.findInjectedElementAt(host,offset)?.containingFile as? KtCodeFragment ?: return
        val copy = contextualFragment(fragment) ?: return
        analyze(copy) {
            for (problem in copy.collectDiagnostics(KaDiagnosticCheckerFilter.ONLY_COMMON_CHECKERS)) {
                if (problem.severity != KaSeverity.ERROR) continue
                for (range in problem.textRanges) {
                    val mapped = manager.injectedToHost(fragment,range)
                    if (!mapped.isEmpty && view.regions.any { mapped.startOffset >= it.start && mapped.endOffset <= it.end })
                        holder.newAnnotation(HighlightSeverity.ERROR,problem.defaultMessage).range(mapped).create()
                }
            }
        }
    }
}

class EmbeddedSyntaxFilter : HighlightErrorFilter() {
    override fun shouldHighlightErrorElement(element:PsiErrorElement):Boolean {
        val file = element.containingFile ?: return true
        if (file is KtFile) return true
        val view = file.embedded() ?: return true
        val range = element.textRange
        if (view.regions.none { it.replaceSyntax && range.startOffset >= it.start && range.endOffset <= it.end }) return true
        return InjectedLanguageManager.getInstance(file.project).findInjectedElementAt(file,range.startOffset)
            ?.containingFile !is KtCodeFragment
    }
}
