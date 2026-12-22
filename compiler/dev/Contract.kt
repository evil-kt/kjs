package dev.kjs.dev

import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.*

// Reuse KSP output only for body-only edits. A changed import, type,
// annotation, property, constructor or declaration outside a class invalidates it.
internal fun KtPsiFactory.contract(text: String, bodyProperty: String?, bodyFactory: String?): List<String> {
    val file = createFile(text)
    val result = mutableListOf<String>()
    var start = 0
    for (klass in file.declarations.filterIsInstance<KtClass>()) {
        for (member in klass.declarations) {
            val body = when {
                member is KtNamedFunction && member.hasBlockBody() && !member.hasModifier(KtTokens.INLINE_KEYWORD) -> member.bodyBlockExpression
                member is KtProperty && bodyProperty != null && member.name == bodyProperty && member.hasModifier(KtTokens.OVERRIDE_KEYWORD) -> {
                    val call = member.initializer as? KtCallExpression
                    if (call != null && bodyFactory != null && call.calleeExpression?.text == bodyFactory)
                        call.lambdaArguments.singleOrNull()?.getLambdaExpression() else null
                }
                else -> null
            } ?: continue
            result.add(text.substring(start, body.textRange.startOffset))
            start = body.textRange.endOffset
        }
    }
    result.add(text.substring(start))
    return result
}
