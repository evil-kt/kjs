@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
// The pinned K2 build exposes the FIR row key only on its type implementation.
@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")
package dev.kjs.query

import com.intellij.codeInsight.completion.CompletionContributor
import com.intellij.codeInsight.completion.CompletionParameters
import com.intellij.codeInsight.completion.CompletionResultSet
import com.intellij.codeInsight.lookup.LookupElementBuilder
import org.jetbrains.kotlin.analysis.api.expressions.expressionType
import org.jetbrains.kotlin.analysis.api.components.resolveToCallCandidates
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.resolution.KaFunctionCall
import org.jetbrains.kotlin.analysis.api.scopes.scope
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.analysis.api.symbols.KaPropertySymbol
import org.jetbrains.kotlin.analysis.api.symbols.KaNamedFunctionSymbol
import org.jetbrains.kotlin.analysis.api.fir.types.KaFirType
import org.jetbrains.kotlin.analysis.api.types.KaClassType
import com.intellij.openapi.module.ModuleUtilCore
import org.jetbrains.kotlin.analysis.api.types.isMarkedNullable
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtImportDirective
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtArrayAccessExpression
import org.jetbrains.kotlin.fir.types.classId
import org.jetbrains.kotlin.fir.types.type
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtValueArgument
import org.jetbrains.kotlin.psi.KtValueArgumentList
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

// Read K2's use-site scope of the concrete receiver. The shared jsinfer
// classifier has no declared members to enumerate.
class ProjectCompletion : CompletionContributor() {
    context(session: KaSession)
    private fun bindings(call: KtCallExpression, registry: TypeProjection): List<KotlinBinding> {
        val candidates = call.resolveToCallCandidates().mapNotNull {
            val candidate = it.candidate as? KaFunctionCall<*> ?: return@mapNotNull null
            if ((candidate.signature.symbol as? KaNamedFunctionSymbol)?.name?.asString() != "invoke") return@mapNotNull null
            val receiver = candidate.dispatchReceiver?.type as? KaFirType
            receiver?.coneType?.viewKey()?.let(registry::invocation)
        }
        val choices = candidates.distinct().singleOrNull() ?: (call.calleeExpression?.expressionType as? KaFirType)
            ?.coneType?.viewKey()?.let(registry::invocation).orEmpty()
        val labels = call.valueArguments.mapNotNull { it.getArgumentName()?.asName?.asString() }
        return choices.filter { choice -> labels.all { name -> choice.parameters.any { it.text==name } } }
    }

    // While the user is typing an incomplete lambda, K2 may still have an
    // error type on the parameter. Ask the actual invoke candidate for the
    // expected callback type instead of depending on a prior diagnostics pass.
    context(session: KaSession)
    private fun callbackFields(ref: KtNameReferenceExpression, registry: TypeProjection): List<TsType>? {
        val lambda = ref.getParentOfType<KtLambdaExpression>(true) ?: return null
        val argument = lambda.parent as? KtValueArgument ?: return null
        val call = argument.getParentOfType<KtCallExpression>(true) ?: return null
        val name = argument.getArgumentName()?.asName?.asString()
        val parameter = bindings(call,registry).mapNotNull { binding ->
            if (name==null) binding.parameters.getOrNull(call.valueArguments.indexOf(argument))
            else binding.parameters.find { it.text == name }
        }.distinct().singleOrNull()
        val fn = parameter?.only?.takeIf { it.kind == "function" } ?: return null
        val position = if (lambda.valueParameters.isEmpty() && ref.getReferencedName()=="it" && fn.parts.size==2) 0
            else lambda.valueParameters.indexOfFirst { it.name == ref.getReferencedName() }
        if (position !in 0 until fn.parts.lastIndex) return null
        return fn[position].takeIf { it.kind=="record" }?.parts
    }

    override fun fillCompletionVariants(parameters: CompletionParameters, result: CompletionResultSet) {
        val name = parameters.position.parent as? KtNameReferenceExpression ?: return
        val argument = name.parent as? KtValueArgument
        if (argument != null && argument.getArgumentExpression() === name) {
            val list = argument.parent as? KtValueArgumentList ?: return
            val call = list.parent as? KtCallExpression ?: return
            val file = parameters.originalFile
            val client = file.project.getServiceIfCreated(ProjectSync::class.java)
                ?.clientFor(ModuleUtilCore.findModuleForPsiElement(file)?.name) ?: return
            if (!client.projection.hasBindings || argument.getArgumentName()!=null) return
            val choices = analyze(call) { bindings(call,client.projection) }
            val prefix = name.text.take((parameters.offset-name.textOffset).coerceAtLeast(0))
            val variants = result.withPrefixMatcher(prefix)
            val remaining = choices.flatMap { binding ->
                val provided = call.valueArguments.mapIndexedNotNull { i,arg ->
                    if (arg === argument) null else arg.getArgumentName()?.asName?.asString() ?: binding.parameters.getOrNull(i)?.text
                }
                binding.parameters.filter { it.text !in provided && !binding.excludes(it.text,provided) &&
                    variants.prefixMatcher.prefixMatches(it.text) }
            }.distinct()
            if (remaining.isEmpty()) return
            for (p in remaining) {
                variants.addElement(LookupElementBuilder.create(p.text)
                    .withTailText(" = ",true).withTypeText(parameterLabel(p.only) + if (p.kind=="optional") " (optional)" else "")
                    .withInsertHandler { ctx,_ ->
                        val end = ctx.tailOffset
                        ctx.document.insertString(end," = ")
                        ctx.editor.caretModel.moveToOffset(end+3)
                    })
            }
            result.stopHere()
            return
        }
        val dot = name.parent as? KtQualifiedExpression ?: return
        if (dot.selectorExpression !== name) return
        val receiver = dot.receiverExpression
        if (dot.getParentOfType<KtImportDirective>(true) != null) {
            val pkg = receiver.text.replace("`","").replace(Regex("\\s+"),"")
            if (pkg.substringBefore('.') !in setOf("local","npm","node") && !receiver.text.startsWith("`")) return
            val file = parameters.originalFile
            val client = file.project.getServiceIfCreated(ProjectSync::class.java)
                ?.clientFor(ModuleUtilCore.findModuleForPsiElement(file)?.name) ?: return
            val items = try { client.importCandidates(pkg) } catch (_: java.io.IOException) { return }
            for (item in items) result.addElement(LookupElementBuilder.create(item).withTypeText(client.importLabel(pkg,item),true))
            if (items.isNotEmpty()) result.stopHere()
            return
        }
        val choices = analyze(receiver) {
            fun KaClassType.fields() = scope?.getCallableSignatures { true }
                ?.filter { it.symbol is KaPropertySymbol }?.toList().orEmpty()
            val file = parameters.originalFile
            val client = file.project.getServiceIfCreated(ProjectSync::class.java)
                ?.clientFor(ModuleUtilCore.findModuleForPsiElement(file)?.name) ?: return@analyze null
            val registry = client.projection
            fun KaClassType.key() = (this as? KaFirType)?.coneType?.viewKey(registry)
            val actual = receiver.expressionType
            val type = actual as? KaClassType
            // Array<out T>[i] can have a captured KaType at a partially
            // edited selector. Use the element view only for kotlin.Array.
            if (receiver is KtArrayAccessExpression) {
                val array = (receiver.arrayExpression?.expressionType as? KaFirType)?.coneType
                if (array?.classId == arrayId) {
                    val key = array.typeArguments.singleOrNull()?.type?.viewKey(registry)
                    if (key != null) return@analyze outline(registry.row(key).parts)
                }
            }
            if (type == null && registry.hasBindings && receiver is KtNameReferenceExpression) {
                val fields = callbackFields(receiver,registry) ?: return@analyze null
                return@analyze outline(fields)
            }
            if (type == null) return@analyze null
            val id = type.key() ?: return@analyze null
            val row = registry.row(id)
            registry.invocation(id)?.let { candidates ->
                val signature = candidates.joinToString(" | ") { binding ->
                    binding.parameters.joinToString(", ", "(", ")") {
                        it.text + (if (binding.hasDefault(it)) "?" else "") + ": " + parameterLabel(it.only)
                    }
                }
                return@analyze outline(row.parts) + ("invoke" to signature)
            }
            // Asking K2 to build the 501 signatures of a wide record would
            // fetch unrelated deferred members. Read just the available outline.
            if (type.classId.editorRow()!=null || row.parts.any { it.kind in setOf("pending","operator","operation","remoteMethod") })
                return@analyze outline(row.parts)
            type.fields().map { member ->
                val prop = member.symbol as KaPropertySymbol
                val field = member.returnType as? KaClassType
                val label = when {
                    field == null -> "TS"
                    field.key()!=null -> {
                        val child = field.key()?.let { registry.rows[it] }
                        field.key()?.let(registry.named::label) ?: if (child == null || child.parts.any { it.kind == "pending" }) "TS object"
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

    private fun parameterLabel(t: TsType, scalar: Boolean = true): String = when (t.kind) {
        "text" -> quote(t.text)
        "numeric","bool" -> t.text
        "null","undefined" -> t.kind
        "number" -> if (scalar) "Int | Double" else "Double"
        "keys" -> "keyof " + parameterLabel(t.only)
        "kotlin" -> t.text.substringAfterLast('.') + if (t.parts.isEmpty()) "" else
            t.parts.joinToString(", ", "<", ">") { parameterLabel(it,false) }
        "record" -> t.describe()
        "param" -> t.text
        "array","readonlyArray" -> "Array<"+parameterLabel(t.only,false)+">"
        "nullable" -> parameterLabel(t.only,scalar) + when (t.text) {
            "undefined" -> " | undefined"
            "both" -> " | null | undefined"
            else -> " | null"
        }
        "union" -> t.parts.joinToString(" | ") { parameterLabel(it,scalar) }
        "function" -> t.parts.dropLast(1).joinToString(", ", "(", ") -> ") { parameterLabel(it,false) } + parameterLabel(t.parts.last(),false)
        else -> kotlinType(t)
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
                "operation" -> {
                    val signature = it.parts.getOrNull(1)
                    val kind = if (it[0].text=="construct") "new " else ""
                    if (signature?.kind!="signature") kind+"function"
                    else kind + signature[1].parts.joinToString(", ","(",")") { p -> p.text + if (p.optional) "?" else "" } +
                        if (it.parts.size>2) " (+${it.parts.size-2})" else ""
                }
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
