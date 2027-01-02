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
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.*
import com.intellij.psi.impl.source.tree.injected.InjectionBackgroundSuppressor
import com.intellij.psi.xml.XmlTag
import org.jetbrains.kotlin.idea.KotlinLanguage
import org.jetbrains.kotlin.psi.KtFile

private fun PsiFile.report() = project.getServiceIfCreated(Documents::class.java)?.current(this)
internal fun PsiFile.editorView() = project.getServiceIfCreated(Documents::class.java)?.editorView(this)

// Physical ranges must stay in source order. Only the analysis copy rotates
// template-first files so that Kotlin sees declarations before their uses.
class VueInjector : MultiHostInjector {
    override fun elementsToInjectIn() = listOf(PsiLanguageInjectionHost::class.java)
    override fun getLanguagesToInject(registrar: MultiHostRegistrar, context: PsiElement) {
        val file = context.containingFile ?: return
        if (file.fileType.name != "Vue.js") return
        val source = file.editorView()?.model ?: return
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
            host.putUserData(InjectionBackgroundSuppressor.SUPPRESS_INJECTION_BACKGROUND, Unit)
            val r = model.regions[i]
            val prefix = (if (i == 0) model.prefix.orEmpty() else "") + r.prefix.orEmpty()
            val suffix = r.suffix.orEmpty() + (if (i == places.lastIndex) model.suffix.orEmpty() else "")
            registrar.addPlace(prefix, suffix, host, range)
        }
        registrar.doneInjecting()

        // KVUE lifts imports out of the setup function. Parse the physical
        // header on its own so imports never land inside the synthetic body.
        val (script, body) = places[model.analysisStart]
        if (context !== script || body.startOffset == 0 || (script.parent as? XmlTag)?.localName != "script") return
        val headerEnd = script.text.subSequence(0, body.startOffset).trimEnd().length
        if (headerEnd > 0) registrar.startInjecting(KotlinLanguage.INSTANCE)
            .addPlace(null, null, script, TextRange(0, headerEnd))
            .doneInjecting()
    }
}

class Members : CompletionContributor() {
    override fun beforeCompletion(context: CompletionInitializationContext) {
        // WebStorm caches the Vue completion copy. Give the Kotlin fragment
        // a distinct placeholder so a prior JS copy at this offset is reparsed.
        val file = context.file
        val host = InjectedLanguageManager.getInstance(file.project).getTopLevelFile(file)
        if (host !== file && host.editorView() != null) {
            context.dummyIdentifier = "KjsDummyIdentifier"
        }
    }

    override fun fillCompletionVariants(parameters: CompletionParameters, result: CompletionResultSet) {
        val file = parameters.originalFile
        val manager = InjectedLanguageManager.getInstance(file.project)
        val host = manager.getTopLevelFile(file)
        val offset = manager.injectedToHost(file, parameters.offset)
        val dot = host.viewProvider.contents.memberDot(offset) ?: return
        val names = host.editorView()?.members?.get(dot)?.takeIf { it.isNotEmpty() } ?: return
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
        val reference = host.report()?.references?.entries?.singleOrNull {
            position in it.key.start until it.key.end
        }?.value ?: return null
        val target = reference.target
        val token = when {
            target != null && host === file -> file.findElementAt(target.start)
            target != null -> manager.findInjectedElementAt(host, target.start)
            reference.npmTarget != null -> declaration(host, reference.npmTarget)
            reference.signature != null -> host.project.getServiceIfCreated(Documents::class.java)
                ?.declaration(host, reference.signature)?.let { declaration(host, it) }
            else -> null
        }
        return token?.let { arrayOf(it) }
    }

    private fun declaration(host: PsiFile, target: JsDeclaration): PsiElement? {
        val virtual = LocalFileSystem.getInstance().findFileByPath(target.file) ?: return null
        val file = host.manager.findFile(virtual) ?: return null
        if (target.offset !in 0 until file.textLength) return null
        return file.findElementAt(target.offset)?.takeIf {
            it.textOffset == target.offset && it.text == target.identifier
        }
    }
}

class Checks : Annotator {
    override fun annotate(element: PsiElement, holder: AnnotationHolder) {
        val host = element as? PsiFile ?: return
        val report = host.report() ?: return
        for ((range, reference) in report.references) {
            val kind = reference.kind ?: continue
            holder.newSilentAnnotation(HighlightSeverity.INFORMATION)
                .range(TextRange(range.start, range.end)).textAttributes(kind.color()).create()
        }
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
        val model = file.editorView()?.model ?: return true
        val range = element.textRange
        if (model.regions.none { it.replaceSyntax && range.startOffset >= it.start && range.endOffset <= it.end }) return true
        return InjectedLanguageManager.getInstance(file.project).findInjectedElementAt(file,range.startOffset)
            ?.containingFile !is KtFile
    }
}
