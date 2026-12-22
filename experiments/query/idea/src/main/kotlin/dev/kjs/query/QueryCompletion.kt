package dev.kjs.query

import com.intellij.codeInsight.completion.CompletionContributor
import com.intellij.codeInsight.completion.CompletionParameters
import com.intellij.codeInsight.completion.CompletionResultSet
import com.intellij.codeInsight.lookup.LookupElementBuilder
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.analysis.api.expressions.expressionType
import org.jetbrains.kotlin.analysis.api.scopes.declaredMemberScope
import org.jetbrains.kotlin.analysis.api.symbols.KaClassSymbol
import org.jetbrains.kotlin.analysis.api.symbols.KaPropertySymbol
import org.jetbrains.kotlin.analysis.api.symbols.KaNamedFunctionSymbol
import org.jetbrains.kotlin.analysis.api.types.KaClassType
import org.jetbrains.kotlin.analysis.api.types.isMarkedNullable
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression

// Archived Gradle demo for the old class-backed KLIBs. The runnable Query
// demo uses idea/src/ProjectCompletion.kt and the shared jsinfer receiver.
open class QueryCompletion : CompletionContributor() {
    protected open fun overview(parameters: CompletionParameters, id: String): List<Pair<String, String>>? = null

    override fun fillCompletionVariants(parameters: CompletionParameters, result: CompletionResultSet) {
        val name = parameters.position.parent as? KtNameReferenceExpression ?: return
        val access = name.parent as? KtDotQualifiedExpression ?: return
        if (access.selectorExpression !== name) return
        val receiver = access.receiverExpression
        val fields = analyze(receiver) {
            val type = receiver.expressionType as? KaClassType ?: return@analyze null
            if (type.classId.packageFqName.asString() != LEGACY_PROJECTIONS) return@analyze null
            overview(parameters, type.classId.shortClassName.asString())?.let { return@analyze it }
            val symbol = type.symbol as? KaClassSymbol ?: return@analyze null
            symbol.declaredMemberScope.callables.mapNotNull {
                when (it) {
                    is KaPropertySymbol -> {
                        val field = it.returnType as? KaClassType
                        val label = if (field?.classId?.packageFqName?.asString() == LEGACY_PROJECTIONS &&
                            field.classId.shortClassName.asString().startsWith("Deferred_")) "TS object"
                        else if (field?.classId?.packageFqName?.asString() == LEGACY_PROJECTIONS) {
                            // Shape IDs are internal. Show a one-level member preview in the popup.
                            (field.symbol as? KaClassSymbol)?.declaredMemberScope?.callables
                                ?.mapNotNull { member -> when (member) {
                                    is KaPropertySymbol -> member.name.asString()
                                    is KaNamedFunctionSymbol -> member.name.asString()
                                    else -> null
                                } }?.sorted()
                                ?.joinToString(", ", "{ ", " }", limit = 4)
                        } else field?.classId?.shortClassName?.asString()
                        val suffix = if (field?.isMarkedNullable == true) "?" else ""
                        it.name.asString() to ((label ?: "TS") + suffix)
                    }
                    is KaNamedFunctionSymbol -> it.name.asString() to "function"
                    else -> null
                }
            }.toList()
        } ?: return
        for ((field, type) in fields) {
            result.addElement(LookupElementBuilder.create(field).withTypeText(type, true))
        }
        result.stopHere()
    }
}
