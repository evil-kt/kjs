package dev.kjs.webstorm

import com.intellij.codeInsight.completion.*
import com.intellij.codeInsight.highlighting.HighlightErrorFilter
import com.intellij.codeInsight.lookup.LookupElementBuilder
import com.intellij.codeInsight.navigation.actions.GotoDeclarationHandler
import com.intellij.lang.annotation.*
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.lang.injection.MultiHostInjector
import com.intellij.lang.injection.MultiHostRegistrar
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.util.TextRange
import com.intellij.psi.*
import org.jetbrains.kotlin.idea.KotlinLanguage
import org.jetbrains.kotlin.psi.KtFile

private fun PsiFile.snapshot() = project.getServiceIfCreated(Documents::class.java)?.current(this)

// Physical ranges must stay in source order. Only the analysis copy rotates
// template-first files so that Kotlin sees declarations before their uses.
class VueInjector : MultiHostInjector {
    override fun elementsToInjectIn() = listOf(PsiLanguageInjectionHost::class.java)
    override fun getLanguagesToInject(registrar: MultiHostRegistrar, context: PsiElement) {
        val file = context.containingFile ?: return
        if (file.fileType.name != "Vue.js") return
        val source = file.snapshot()?.model ?: return
        val model = if (file === file.originalFile) source
            else source.forCopy(file.originalFile.viewProvider.contents, file.viewProvider.contents) ?: return
        if (model.regions.none { context.textRange.contains(it.start) }) return
        val places = model.regions.map { part ->
            val host = generateSequence(file.findElementAt(part.start)) { it.parent }
                .filterIsInstance<PsiLanguageInjectionHost>()
                .firstOrNull { it.isValidHost && it.textRange.endOffset >= part.end } ?: return
            host to TextRange(part.start, part.end).shiftLeft(host.textRange.startOffset)
        }
        if (places.none { it.first === context }) return
        registrar.startInjecting(KotlinLanguage.INSTANCE)
        places.forEachIndexed { i, (host, range) ->
            val r = model.regions[i]
            val prefix = (if (i == 0) model.prefix.orEmpty() else "") + r.prefix.orEmpty()
            val suffix = r.suffix.orEmpty() + (if (i == places.lastIndex) model.suffix.orEmpty() else "")
            registrar.addPlace(prefix, suffix, host, range)
        }
        registrar.doneInjecting()
    }
}

class Members : CompletionContributor() {
    override fun fillCompletionVariants(parameters: CompletionParameters, result: CompletionResultSet) {
        val file = parameters.originalFile
        val manager = InjectedLanguageManager.getInstance(file.project)
        val host = manager.getTopLevelFile(file)
        val model = host.snapshot() ?: return
        val offset = manager.injectedToHost(file, parameters.offset)
        val text = host.viewProvider.contents
        if (offset !in 1..text.length) return
        var dot = offset - 1
        while (dot >= 0 && (text[dot].isLetterOrDigit() || text[dot] == '_')) dot--
        val names = model.report.members[dot]?.takeIf { it.isNotEmpty() } ?: return
        names.forEach { name ->
            result.addElement(LookupElementBuilder.create(name).withTypeText("kjs"))
        }
        result.stopHere()
    }
}

class Navigation : GotoDeclarationHandler {
    override fun getGotoDeclarationTargets(sourceElement: PsiElement?, offset: Int, editor: Editor): Array<PsiElement>? {
        val file = sourceElement?.containingFile as? KtFile ?: return null
        val manager = InjectedLanguageManager.getInstance(file.project)
        val host = manager.getTopLevelFile(file)
        val position = manager.injectedToHost(file, offset)
        val target = host.snapshot()?.report?.references?.entries?.singleOrNull {
            position in it.key.start until it.key.end
        }?.value ?: return null
        val token = if (host === file) file.findElementAt(target.start) else manager.findInjectedElementAt(host, target.start)
        return token?.let { arrayOf(it) }
    }
}

class Checks : Annotator {
    override fun annotate(element: PsiElement, holder: AnnotationHolder) {
        val host = element as? PsiFile ?: return
        val report = host.snapshot()?.report ?: return
        for ((range, message) in report.errors) {
            if (range.start < range.end && range.end <= host.textLength) {
                holder.newAnnotation(HighlightSeverity.ERROR, "kjs: $message")
                    .range(TextRange(range.start,range.end)).create()
            }
        }
    }
}

class SyntaxFilter : HighlightErrorFilter() {
    override fun shouldHighlightErrorElement(element: PsiErrorElement): Boolean {
        val file = element.containingFile ?: return true
        if (file is KtFile) return true
        val model = file.snapshot()?.model ?: return true
        val range = element.textRange
        if (model.regions.none { it.replaceSyntax && range.startOffset >= it.start && range.endOffset <= it.end }) return true
        return InjectedLanguageManager.getInstance(file.project).findInjectedElementAt(file,range.startOffset)
            ?.containingFile !is KtFile
    }
}
