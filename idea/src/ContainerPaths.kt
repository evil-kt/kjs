@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
package dev.kjs.query

import com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.components.resolveToCall
import org.jetbrains.kotlin.analysis.api.resolution.singleFunctionCallOrNull
import org.jetbrains.kotlin.idea.references.mainReference
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

/** Work backwards from a read. A property of a container and the same
 * property of its element are unrelated until a matching operation is proven. */
internal sealed interface Access {
    data object Element : Access
    data class Field(val name: String) : Access
}
internal typealias AccessPath = List<Access>
internal data class Route(val expression: KtExpression?, val path: AccessPath)

private val refValue = Access.Field("value")
private val factories = setOf("kotlin.collections.listOf","kotlin.collections.arrayListOf",
    "kotlin.collections.mutableListOf","kotlin.arrayOf")
private val readers = setOf("first","last","firstOrNull","lastOrNull","single","singleOrNull",
    "find","findLast","elementAt","elementAtOrNull","getOrNull")
private val filters = setOf("filter","filterNot","filterNotNull","take","drop","reversed","toList")
private val iterators = setOf("filter","filterNot","map","mapNotNull","forEach","any","all","none",
    "count","first","last","single","firstOrNull","lastOrNull","singleOrNull","find","findLast")

internal class ContainerPaths(
    private val cfg: KotlinFlow,
    private val runtimes: Map<String,String>,
    private val owner: KtNamedFunction?
) {
    private val ids = mutableMapOf<KtExpression,String?>()

    context(_: KaSession)
    private fun id(expr: KtExpression): String? {
        if (expr in ids) return ids[expr]
        val symbol = expr.resolveToCall()?.singleFunctionCallOrNull()?.signature?.symbol
        val key = symbol?.callableId?.asSingleFqName()?.asString()
        val target = if (key != null && key.startsWith("kotlin.")) key else {
            val fn = symbol?.psi as? KtNamedFunction
            val provider = fn?.containingFile?.virtualFile?.path?.let(runtimes::get)
            if (provider == "vue") "vue." + fn.name else null
        }
        ids[expr] = target
        return target
    }

    private fun result(lambda: KtLambdaExpression?): KtExpression? {
        val body = lambda?.bodyExpression ?: return null
        if (PsiTreeUtil.findChildOfType(body,KtReturnExpression::class.java)!=null) return null
        return body.statements.lastOrNull()
    }

    context(_: KaSession)
    fun route(expression: KtExpression, path: AccessPath): List<Route>? {
        fun one(value: KtExpression?, next: AccessPath = path) = listOf(Route(value,next))
        if (expression is KtNameReferenceExpression) {
            val (lambda,index) = cfg.callbackInputs[expression] ?: return null
            cfg.bindings.parameter(lambda,index,path)?.let { return it }
            val call = lambda.getParentOfType<KtCallExpression>(true) ?: return null
            if (index!=0 || call.valueArguments.lastOrNull()?.getArgumentExpression()!=lambda) return null
            val parent = call.parent as? KtQualifiedExpression ?: return null
            if (parent.selectorExpression!=call) return null
            val operation = id(call)?.removePrefix("kotlin.collections.") ?: return null
            return if (operation in iterators) one(parent.receiverExpression,listOf(Access.Element)+path) else null
        }
        if (expression is KtArrayAccessExpression) {
            return when (id(expression)) {
                "kotlin.Array.get", "kotlin.collections.List.get", "kotlin.collections.MutableList.get",
                "kotlin.collections.ArrayList.get" -> one(expression.arrayExpression,listOf(Access.Element)+path)
                else -> null
            }
        }
        if (expression is KtQualifiedExpression) {
            val receiver = expression.receiverExpression
            val selector = expression.selectorExpression
            if (selector is KtNameReferenceExpression)
                return one(receiver,listOf(Access.Field(selector.getReferencedName()))+path)
            val call = selector as? KtCallExpression ?: return null
            val operation = id(call)?.removePrefix("kotlin.collections.") ?: return null
            if (operation in readers) return one(receiver,listOf(Access.Element)+path)
            if (operation in filters && path.firstOrNull()==Access.Element) return one(receiver)
            if (operation in setOf("map","mapNotNull") && path.firstOrNull()==Access.Element) {
                val lambda = call.valueArguments.singleOrNull()?.getArgumentExpression() as? KtLambdaExpression
                return one(result(lambda),path.drop(1))
            }
            return null
        }
        val call = expression as? KtCallExpression ?: return null
        val target = id(call) ?: return null
        val args = call.valueArguments
        val arg = args.firstOrNull()?.getArgumentExpression()
        return when {
            target in factories && path.firstOrNull()==Access.Element -> args.map {
                val next = if (it.getSpreadElement()!=null) path else path.drop(1)
                Route(it.getArgumentExpression(),next)
            }
            target in setOf("vue.ref","vue.shallowRef") && path.firstOrNull()==refValue -> one(arg,path.drop(1))
            target=="vue.computed" && path.firstOrNull()==refValue ->
                one(result(arg as? KtLambdaExpression),path.drop(1))
            target=="vue.unref" -> one(arg,listOf(refValue)+path)
            target in setOf("vue.reactive","vue.readonly","vue.shallowReactive","vue.shallowReadonly") -> one(arg)
            else -> null
        }
    }

    // Without a proof of aliasing and evaluation order, a write through a
    // container cannot be treated as a strong update of the local variable.
    private fun property(expression: KtExpression?): KtProperty? {
        var reference = expression as? KtNameReferenceExpression ?: return null
        val seen = mutableSetOf<KtProperty>()
        while (true) {
            val holder = reference.mainReference.resolve() as? KtProperty ?: return null
            if (!holder.isLocal || holder.hasDelegate() || !seen.add(holder)) return null
            if (holder.isVar) return holder
            reference = holder.initializer as? KtNameReferenceExpression ?: return holder
        }
    }

    private val mutations by lazy {
        val changes = mutableMapOf<Pair<KtProperty,Access>,MutableList<Route>>()
        if (owner != null) for (assignment in PsiTreeUtil.findChildrenOfType(owner,KtBinaryExpression::class.java)) {
            if (assignment.operationToken!=KtTokens.EQ) continue
            val (holder,field) = when (val lhs = assignment.left) {
                is KtArrayAccessExpression -> property(lhs.arrayExpression) to Access.Element
                is KtQualifiedExpression -> property(lhs.receiverExpression) to
                    Access.Field((lhs.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() ?: continue)
                else -> continue
            }
            if (holder!=null) changes.getOrPut(holder to field) { mutableListOf() }.add(Route(assignment.right,emptyList()))
        }
        if (owner != null) for (expression in PsiTreeUtil.findChildrenOfType(owner,KtDotQualifiedExpression::class.java)) {
            val call = expression.selectorExpression as? KtCallExpression ?: continue
            val method = (call.calleeExpression as? KtNameReferenceExpression)?.getReferencedName()
            if (method !in setOf("add","addAll","set","fill")) continue
            val holder = property(expression.receiverExpression) ?: continue
            val argument = call.valueArguments.lastOrNull()?.getArgumentExpression()
            val path = if (method=="addAll") listOf(Access.Element) else emptyList()
            changes.getOrPut(holder to Access.Element) { mutableListOf() }.add(Route(argument,path))
        }
        changes
    }

    fun writes(value: KtNameReferenceExpression, path: AccessPath): List<Route> {
        if (mutations.isEmpty()) return emptyList()
        val local = property(value) ?: return emptyList()
        return mutations[local to path.first()].orEmpty().map { Route(it.expression,it.path+path.drop(1)) }
    }
}
