@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)

package dev.kjs.query

import com.intellij.codeInsight.completion.CompletionContributor
import com.intellij.codeInsight.completion.CompletionParameters
import com.intellij.codeInsight.completion.CompletionResultSet
import com.intellij.codeInsight.lookup.LookupElementBuilder
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.annotations.KaAnnotationValue
import org.jetbrains.kotlin.analysis.api.types.KaClassType
import org.jetbrains.kotlin.analysis.api.types.KaDynamicType
import com.intellij.openapi.module.ModuleUtilCore
import org.jetbrains.kotlin.analysis.api.resolution.resolveSuccessfulSymbol
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.analysis.api.symbols.KaNamedFunctionSymbol
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

// Only offer record keys inside literal pairs of @JsSignature constructors.
// The consumer's parameter owns the expected shape, even several levels down.
class ExpectedKeys : CompletionContributor() {
    override fun fillCompletionVariants(parameters: CompletionParameters, result: CompletionResultSet) {
        val literal = parameters.position.getParentOfType<KtStringTemplateExpression>(false) ?: return
        val pair = literal.parent as? KtBinaryExpression ?: return
        if (pair.left !== literal || pair.operationReference.text != "to") return
        val sync = literal.project.getServiceIfCreated(ProjectSync::class.java) ?: return
        val client = sync.clientFor(ModuleUtilCore.findModuleForPsiElement(literal)?.name) ?: return
        val candidates = analyze(literal) {
            var current = container(pair) ?: return@analyze emptyList()
            val used = current.valueArguments.mapNotNull {
                val other = it.getArgumentExpression() as? KtBinaryExpression ?: return@mapNotNull null
                if (other === pair) null else key(other)
            }
            val path = mutableListOf<String>()
            while (true) {
                val factory = resolve(current) ?: return@analyze emptyList()
                if (factory.jsContract() == null || factory.valueParameters.none { it.isVararg }) return@analyze emptyList()
                val outer = current.parent as? KtBinaryExpression ?: break
                if (outer.right !== current || outer.operationReference.text != "to") return@analyze emptyList()
                path.add(0, key(outer) ?: return@analyze emptyList())
                current = container(outer) ?: return@analyze emptyList()
            }
            val consumer = container(current) ?: return@analyze emptyList()
            val index = consumer.valueArguments.indexOfFirst { it.getArgumentExpression() === current }
            val function = resolve(consumer) ?: return@analyze emptyList()
            val symbol = function.callableId ?: return@analyze emptyList()
            val pkg = symbol.packageName.asString()
            val name = symbol.callableName.asString()
            val contract = function.jsContract()
            val target = when {
                contract != null -> Binding(name, contract, symbol.asSingleFqName().asString())
                pkg == "dev.kjs.tables" -> Binding(name)
                pkg.startsWith("dev.kjs.npm.") -> Binding(pkg.removePrefix("dev.kjs.npm.") + "." + name)
                else -> client.importedBinding(pkg, name) ?: return@analyze emptyList()
            }
            client.expectedKeys(target, index, path).filter { it.text !in used }
        }
        for (candidate in candidates) {
            val label = candidate[0].describe() + if (candidate.optional) " (optional)" else ""
            result.addElement(LookupElementBuilder.create(candidate.text).withTypeText(label, true))
        }
        if (candidates.isNotEmpty()) result.stopHere()
    }

    private fun container(e: KtExpression) = ((e.parent as? KtValueArgument)?.parent as? KtValueArgumentList)?.parent as? KtCallExpression
    private fun key(e: KtBinaryExpression) = ((e.left as? KtStringTemplateExpression)?.entries?.singleOrNull()
        as? KtLiteralStringTemplateEntry)?.text

    context(session: KaSession)
    private fun resolve(call: KtCallExpression) = call.resolveSuccessfulSymbol() as? KaNamedFunctionSymbol
}

internal fun KaNamedFunctionSymbol.jsContract(): String? {
    val result = returnType
    if (result !is KaDynamicType && (result as? KaClassType)?.classId?.asSingleFqName()?.asString() != "dev.kjs.jsinfer") return null
    val annotation = annotations.firstOrNull { it.classId?.asSingleFqName()?.asString() == "dev.kjs.JsSignature" } ?: return null
    val constant = annotation.arguments.singleOrNull()?.expression as? KaAnnotationValue.ConstantValue
    return constant?.value?.value as? String
}
