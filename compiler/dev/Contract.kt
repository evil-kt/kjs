package dev.kjs.dev

import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.*

// Omit only bodies which cannot change the calling convention or code
// inlined into other files. Keep default arguments and inferred signatures.
internal fun KtPsiFactory.contract(text: String, bodyProperty: String?, bodyFactory: String?,
                                  perFile: Boolean = false, checkedResults: Set<String> = emptySet()): List<String> {
    val file = createFile(text)
    val result = mutableListOf<String>()
    var start = 0
    fun inspect(member: KtDeclaration, top: Boolean) {
        if (member is KtClass || (perFile && member is KtObjectDeclaration)) {
            if (top || perFile) (member as KtClassOrObject).declarations.forEach { inspect(it, false) }
            return
        }
        if (top && !perFile) return
        val body = when {
            member is KtNamedFunction && !member.hasModifier(KtTokens.INLINE_KEYWORD) &&
                (member.hasBlockBody() || perFile && (member.typeReference != null ||
                    top && member.name in checkedResults)) -> member.bodyExpression
            !top && member is KtProperty && bodyProperty != null && member.name == bodyProperty && member.hasModifier(KtTokens.OVERRIDE_KEYWORD) -> {
                val call = member.initializer as? KtCallExpression
                if (call != null && bodyFactory != null && call.calleeExpression?.text == bodyFactory)
                    call.lambdaArguments.singleOrNull()?.getLambdaExpression() else null
            }
            else -> null
        } ?: return
        if (body.text.contains("contract")) return
        result.add(text.substring(start, body.textRange.startOffset))
        start = body.textRange.endOffset
    }
    file.declarations.forEach { inspect(it, true) }
    result.add(text.substring(start))
    return result
}

// Shared by the incremental ABI tracker and IDEA's unsaved PSI model.
// The IR pass resolves the actual annotation symbols at compilation.
internal fun KtAnnotated.hasJsMarker(id: String): Boolean {
    if (annotationEntries.isEmpty()) return false
    val simple = id.substringAfterLast('.')
    return annotationEntries.any { annotation ->
        val ref = annotation.typeReference?.text ?: return@any false
        val head = ref.substringBefore('.')
        val renamed = containingKtFile.importDirectives.firstOrNull {
            it.importedName?.asString()==head && !it.isAllUnder
        }?.importedFqName?.asString()
        if (renamed!=null) renamed + ref.removePrefix(head)==id
        else ref==id || (ref==simple && simple!="Ignore") || id.endsWith(".$ref") && '.' in ref
    }
}

internal fun KtNamedDeclaration.publicJsMember(): Boolean =
    !hasModifier(KtTokens.PRIVATE_KEYWORD) && !hasModifier(KtTokens.INTERNAL_KEYWORD) &&
    !hasModifier(KtTokens.PROTECTED_KEYWORD) && !hasModifier(KtTokens.EXTERNAL_KEYWORD) &&
    !hasModifier(KtTokens.EXPECT_KEYWORD) && !hasJsMarker("dev.kjs.JsIgnore") &&
    !hasJsMarker("kotlin.js.JsExport.Ignore") &&
    !(this is KtNamedFunction && typeParameters.any { it.hasModifier(KtTokens.REIFIED_KEYWORD) }) &&
    !(this is KtClass && isAnnotation())

internal fun KtNamedDeclaration.jsEntry(): Boolean {
    if (parent !is KtFile || !publicJsMember()) return false
    if (this !is KtClassOrObject && this !is KtNamedFunction && this !is KtProperty) return false
    return !containingKtFile.hasJsMarker("dev.kjs.JsIgnore") ||
        hasJsMarker("kotlin.js.JsExport") || containingKtFile.hasJsMarker("kotlin.js.JsExport")
}
