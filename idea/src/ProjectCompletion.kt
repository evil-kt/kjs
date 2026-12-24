@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
// The pinned K2 build exposes the FIR row key only on its type implementation.
@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")
package dev.kjs.query

import com.intellij.codeInsight.completion.CompletionContributor
import com.intellij.codeInsight.completion.CompletionParameters
import com.intellij.codeInsight.completion.CompletionResultSet
import com.intellij.codeInsight.lookup.LookupElementBuilder
import org.jetbrains.kotlin.analysis.api.expressions.expressionType
import org.jetbrains.kotlin.analysis.api.scopes.scope
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.analysis.api.symbols.KaPropertySymbol
import org.jetbrains.kotlin.analysis.api.fir.types.KaFirType
import org.jetbrains.kotlin.analysis.api.types.KaClassType
import com.intellij.openapi.module.ModuleUtilCore
import org.jetbrains.kotlin.analysis.api.types.isMarkedNullable
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtImportDirective
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

// Read K2's use-site scope of the concrete receiver. The shared jsinfer
// classifier has no declared members to enumerate.
class ProjectCompletion : CompletionContributor() {
    override fun fillCompletionVariants(parameters: CompletionParameters, result: CompletionResultSet) {
        val name = parameters.position.parent as? KtNameReferenceExpression ?: return
        val dot = name.parent as? KtQualifiedExpression ?: return
        if (dot.selectorExpression !== name) return
        val receiver = dot.receiverExpression
        if (dot.getParentOfType<KtImportDirective>(true) != null) {
            val pkg = receiver.text.replace("`","").replace(Regex("\\s+"),"")
            if (pkg.substringBefore('.') !in setOf("local","npm","node")) return
            val file = parameters.originalFile
            val client = file.project.getServiceIfCreated(ProjectSync::class.java)
                ?.clientFor(ModuleUtilCore.findModuleForPsiElement(file)?.name) ?: return
            val items = try { client.importCandidates(pkg) } catch (_: java.io.IOException) { return }
            for (item in items) result.addElement(LookupElementBuilder.create(item).withTypeText(pkg,true))
            if (items.isNotEmpty()) result.stopHere()
            return
        }
        val choices = analyze(receiver) {
            fun KaClassType.carrier() = classId.asSingleFqName().asString() == "dev.kjs.jsinfer"
            fun KaClassType.key() = (this as? KaFirType)?.coneType?.viewKey()
            fun KaClassType.fields() = scope?.getCallableSignatures { true }
                ?.filter { it.symbol is KaPropertySymbol }?.toList().orEmpty()
            val type = receiver.expressionType as? KaClassType ?: return@analyze null
            if (!type.carrier()) return@analyze null
            val file = parameters.originalFile
            val client = file.project.getServiceIfCreated(ProjectSync::class.java)
                ?.clientFor(ModuleUtilCore.findModuleForPsiElement(file)?.name) ?: return@analyze null
            val registry = client.projection
            val id = type.key() ?: return@analyze null
            val row = registry.row(id)
            // Asking K2 to build the 501 signatures of a wide record would
            // fetch unrelated deferred members. Read just the available outline.
            if (row.parts.any { it.kind == "pending" || it.kind == "operator" || it.kind == "remoteMethod" })
                return@analyze outline(row.parts)
            type.fields().map { member ->
                val prop = member.symbol as KaPropertySymbol
                val field = member.returnType as? KaClassType
                val label = when {
                    field == null -> "TS"
                    field.carrier() -> {
                        val child = field.key()?.let { registry.rows[it] }
                        if (child == null || child.parts.any { it.kind == "pending" }) "TS object"
                        else child.parts.map { it.text }.sorted().joinToString(", ","{ "," }",limit=4)
                    }
                    else -> field.classId.shortClassName.asString()
                }
                prop.name.asString() to (label + if (field?.isMarkedNullable == true) "?" else "")
            }
        } ?: return
        for ((key,type) in choices) result.addElement(LookupElementBuilder.create(key).withTypeText(type,true))
        result.stopHere()
    }

    private fun outline(fields: List<TsType>): List<Pair<String,String>> {
        fun display(t: TsType): String = when (t.kind) {
            "shape" -> "TS object"
            "nullable" -> display(t.only) + "?"
            "array", "readonlyArray" -> "Array<" + display(t[0]) + ">"
            "function" -> t.parts.dropLast(1).joinToString(", ","(",") -> ") { display(it) } + display(t.parts.last())
            else -> kotlinType(t)
        }
        fun signature(op: TsType): String {
            val fn = op[0]
            val args = fn.parts.dropLast(1)
            val names = args.mapIndexed { i,v ->
                val prefix = if (fn.text=="rest" && i==args.lastIndex) "vararg " else ""
                val literal = op.parts.drop(1).find { it.text == i.toString() }
                prefix + (literal?.only?.describe()?.take(64) ?: display(v))
            }
            return names.joinToString(", ","(",") -> ") + display(fn.parts.last())
        }
        return fields.map {
            val label = when (it.kind) {
                "remoteMethod" -> "function"
                "operator" -> signature(it)
                "pending" -> when (val hint = it[0].text) {
                    "string" -> "String"
                    "number" -> "Double"
                    "boolean" -> "Boolean"
                    else -> hint.replace(Regex("\\s+"), " ")
                }
                else -> display(it.readType())
            }
            it.text to label
        }
    }
}
