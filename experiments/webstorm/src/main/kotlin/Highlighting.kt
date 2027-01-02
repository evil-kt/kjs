package dev.kjs.webstorm

import com.intellij.codeInsight.daemon.impl.HighlightInfo
import com.intellij.codeInsight.daemon.impl.HighlightInfoFilter
import com.intellij.codeInsight.daemon.impl.HighlightInfoType
import com.intellij.codeInspection.InspectionSuppressor
import com.intellij.codeInspection.SuppressQuickFix
import com.intellij.lang.annotation.AnnotationHolder
import com.intellij.lang.annotation.Annotator
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiFile
import org.jetbrains.kotlin.idea.highlighter.KotlinHighlightingColors as Colors
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.*

// Vue still visits directive values as JS even when Kotlin is injected.
// Leave HTML, Vue inspections and expressions outside the projection alone.
class VueHighlights : HighlightInfoFilter, InspectionSuppressor {
    private fun owns(file: PsiFile?, start: Int, end: Int): Boolean {
        if (file?.fileType?.name != "Vue.js") return false
        val model = file.editorView()?.model ?: return false
        return model.regions.any { start >= it.start && end <= it.end }
    }

    override fun accept(info: HighlightInfo, file: PsiFile?): Boolean {
        if (info.severity != HighlightInfoType.SYMBOL_TYPE_SEVERITY) return true
        val key = info.forcedTextAttributesKey ?: info.type.attributesKey
        if (!key.externalName.startsWith("JS.")) return true
        return !owns(file, info.startOffset, info.endOffset)
    }

    override fun isSuppressedFor(element: PsiElement, toolId: String): Boolean {
        if (toolId != "JSUnresolvedReference" && toolId != "JSDeprecatedSymbols") return false
        val range = element.textRange
        return owns(element.containingFile, range.startOffset, range.endOffset)
    }

    override fun getSuppressActions(element: PsiElement?, toolId: String) = emptyArray<SuppressQuickFix>()
}

internal fun SymbolKind.color() = when (this) {
    SymbolKind.PROPERTY -> Colors.INSTANCE_PROPERTY
    SymbolKind.LOCAL -> Colors.LOCAL_VARIABLE
    SymbolKind.PARAMETER -> Colors.PARAMETER
    SymbolKind.FUNCTION -> Colors.FUNCTION_CALL
    SymbolKind.CONSTRUCTOR -> Colors.CONSTRUCTOR_CALL
}

// The lexer alone cannot distinguish a soft keyword from an identifier.
class KotlinColors : Annotator {
    override fun annotate(element: PsiElement, holder: AnnotationHolder) {
        val parent = element.parent
        val color = when {
            KtTokens.SOFT_KEYWORDS.contains(element.node.elementType) -> Colors.KEYWORD
            parent is KtUserType && parent.referenceExpression === element -> Colors.CLASS
            parent !is KtNamedDeclaration || parent.nameIdentifier !== element -> return
            parent is KtClassOrObject -> Colors.CLASS
            parent is KtNamedFunction -> Colors.FUNCTION_DECLARATION
            parent is KtParameter -> if (parent.hasValOrVar()) Colors.INSTANCE_PROPERTY else Colors.PARAMETER
            parent is KtProperty -> if (parent.isLocal) Colors.LOCAL_VARIABLE else Colors.INSTANCE_PROPERTY
            else -> return
        }
        holder.newSilentAnnotation(HighlightSeverity.INFORMATION).range(element).textAttributes(color).create()
    }
}
