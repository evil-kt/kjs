@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)

package dev.kjs.query

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiManager
import com.intellij.psi.SmartPointerManager
import com.intellij.psi.SmartPsiElementPointer
import com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.analysis.api.components.resolveToCall
import org.jetbrains.kotlin.analysis.api.annotations.*
import org.jetbrains.kotlin.analysis.api.projectStructure.KaSourceModule
import org.jetbrains.kotlin.analysis.api.resolution.singleFunctionCallOrNull
import org.jetbrains.kotlin.analysis.api.resolution.singleVariableAccessCall
import org.jetbrains.kotlin.analysis.api.symbols.*
import org.jetbrains.kotlin.analysis.api.types.*
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

internal typealias EditorAnchor = SmartPsiElementPointer<PsiElement>
internal data class EditorRequest(val module:KaSourceModule, val anchors:List<EditorAnchor>,val snapshot:JsonObject)
internal data class EditorSpec(val module:String,val files:List<String>,val generated:String,
                               val annotations:Set<String>,val callAnnotations:Set<String>)

private fun value(v:KaAnnotationValue):Any? = when(v) {
    is KaAnnotationValue.ConstantValue -> v.value.value
    is KaAnnotationValue.ArrayValue -> v.values.map(::value)
    else -> null
}
private fun annotations(items:Iterable<KaAnnotation>, filter:Set<String>)=items.mapNotNull { item->
    val name=item.classId?.asFqNameString()?.takeIf { it in filter } ?: return@mapNotNull null
    name to item.arguments.associate { it.name.asString() to value(it.expression) }
}.toMap()

context(session:KaSession)
private fun currentModule() = session.useSiteModule

context(session:KaSession)
private fun typeData(type:KaType):Map<String,Any?> {
    val flags=mapOf("nullable" to type.isMarkedNullable)
    return flags+when (type) {
        is KaErrorType -> mapOf("kind" to "unresolved")
        is KaFunctionType -> mapOf("kind" to "function","arguments" to type.parameterTypes.map { typeData(it) },
            "returns" to typeData(type.returnType),"suspend" to type.isSuspend,"receiver" to type.receiverType?.let { typeData(it) })
        is KaClassType -> mapOf("kind" to "class","package" to type.classId.packageFqName.asString(),
            "names" to type.classId.relativeClassName.pathSegments().map { it.asString() },
            "arguments" to type.typeArguments.map { arg -> arg.type?.let { typeData(it) } ?: mapOf("kind" to "star") })
        is KaTypeParameterType -> mapOf("kind" to "variable","name" to type.symbol.name.asString())
        is KaDynamicType -> mapOf("kind" to "dynamic")
        else -> mapOf("kind" to "unresolved")
    }
}

// Only detached facts are sent to a project. Pointers remain in the host
// and are meaningful for this document revision and this module only.
internal fun editorRequest(project:Project,spec:EditorSpec):EditorRequest? {
    val files=spec.files.mapNotNull { path->
        LocalFileSystem.getInstance().findFileByPath(path)?.let { PsiManager.getInstance(project).findFile(it) as? KtFile }
    }
    val first=files.firstOrNull() ?: return null
    // Incomplete syntax must not masquerade as deleting a component.
    if (files.any { PsiTreeUtil.hasErrorElements(it) }) return null
    val module=analyze(first) { currentModule() } as? KaSourceModule ?: return null
    val anchors=mutableListOf<EditorAnchor>()
    fun anchor(element:PsiElement):Int {
        anchors.add(SmartPointerManager.getInstance(project).createSmartPsiElementPointer(element))
        return anchors.lastIndex
    }
    val classes=mutableListOf<Map<String,Any?>>()
    val names=mutableSetOf<String>()
    for (file in files) analyze(file) {
        for (decl in file.declarations.filterIsInstance<KtClass>()) {
            if (decl.annotationEntries.isEmpty()) continue
            val cls=decl.symbol as? KaNamedClassSymbol ?: continue
            val tags=annotations(cls.annotations,spec.annotations)
            if (tags.isEmpty()) continue
            fun properties(owner:KtClass, all:Boolean) = owner.declarations.filterIsInstance<KtProperty>().mapNotNull { p->
                if (!all && p.annotationEntries.isEmpty()) return@mapNotNull null
                val prop=p.symbol
                val metadata=annotations(prop.annotations,spec.annotations)
                if (!all && metadata.isEmpty()) return@mapNotNull null
                val delegate=p.delegateExpression as? KtCallExpression
                val fn=delegate?.resolveToCall()?.singleFunctionCallOrNull()?.signature?.symbol
                mapOf("name" to p.name,"anchor" to anchor(p),"annotations" to metadata,
                    "type" to typeData(prop.returnType),"mutable" to p.isVar,
                    "delegate" to delegate?.let { mapOf("id" to fn?.callableId?.asSingleFqName()?.asString(),
                        "arguments" to it.valueArguments.size,"parameters" to fn?.valueParameters?.size,"anchor" to anchor(it)) })
            }
            // Nested annotated schemas carry ordinary, unannotated fields.
            // Only expose direct declarations requested by the project plugin.
            val nested = decl.declarations.filterIsInstance<KtClass>().mapNotNull { child ->
                if (child.annotationEntries.isEmpty()) return@mapNotNull null
                val item = child.symbol as? KaNamedClassSymbol ?: return@mapNotNull null
                val annotations = annotations(item.annotations,spec.annotations)
                if (annotations.isEmpty()) return@mapNotNull null
                mapOf("name" to child.name,"anchor" to anchor(child),"annotations" to annotations,
                    "interface" to child.isInterface(), "visibility" to item.visibility.name,
                    "parameters" to item.typeParameters.map { it.name.asString() },
                    "properties" to properties(child,true))
            }
            val methods = decl.declarations.filterIsInstance<KtNamedFunction>().mapNotNull { method ->
                if (method.annotationEntries.isEmpty()) return@mapNotNull null
                val item=method.symbol as? KaNamedFunctionSymbol ?: return@mapNotNull null
                val annotations=annotations(item.annotations,spec.annotations)
                if (annotations.isEmpty()) return@mapNotNull null
                mapOf("name" to method.name, "anchor" to anchor(method), "annotations" to annotations,
                    "returns" to typeData(item.returnType),"arguments" to item.valueParameters.map { param ->
                        mapOf("name" to param.name.asString(),"type" to typeData(param.returnType),
                            "annotations" to annotations(param.annotations,spec.annotations))
                    })
            }
            val name=decl.name ?: continue
            names.add(name)
            classes.add(mapOf("package" to file.packageFqName.asString(),"name" to name,"anchor" to anchor(decl),
                "annotations" to tags,"visibility" to cls.visibility.name,"properties" to properties(decl,false),
                "nested" to nested, "methods" to methods,
                "parameters" to cls.typeParameters.map { it.name.asString() },
                "bounds" to cls.typeParameters.map { p -> p.upperBounds.map { typeData(it) } }))
        }
    }
    val calls=mutableListOf<Map<String,Any?>>()
    for (file in files) analyze(file) {
        for (call in PsiTreeUtil.findChildrenOfType(file,KtCallExpression::class.java)) {
            val callee=call.calleeExpression as? KtNameReferenceExpression ?: continue
            val name=callee.getReferencedName()
            val named=call.valueArguments.any { it.isNamed() }
            if (name !in names && (!named && call.lambdaArguments.isEmpty() || spec.callAnnotations.isEmpty())) continue
            val resolved=call.resolveToCall()?.singleFunctionCallOrNull()
            val signature=resolved?.signature
            val target=signature?.symbol
            val tags=target?.let { annotations(it.annotations,spec.callAnnotations) }.orEmpty()
            val id=target?.callableId?.asSingleFqName()?.asString()
            val generated=name in names && (id==null || target.psi?.containingFile?.name?.endsWith(".kt")==true)
            val params=signature?.valueParameters.orEmpty()
            val marked=params.mapNotNull { p->
                if (!named) return@mapNotNull null
                val a=annotations(p.symbol.annotations,spec.callAnnotations)
                if (a.isEmpty()) null else p.name.asString() to a
            }.toMap()
            if (!generated && tags.isEmpty() && marked.isEmpty()) continue
            val args=call.valueArguments.mapNotNull { arg->
                val expr=arg.getArgumentExpression() ?: return@mapNotNull null
                val param=resolved?.valueArgumentMapping?.get(expr)?.name?.asString() ?: arg.getArgumentName()?.asName?.asString()
                val ref=KtPsiUtil.deparenthesize(expr)
                val access=if (param in marked.keys) ref?.resolveToCall()?.singleVariableAccessCall()?.signature?.symbol else null
                mapOf("name" to param,"anchor" to anchor(expr),"annotations" to marked[param],
                    "nameAnchor" to arg.getArgumentName()?.referenceExpression?.let(::anchor),
                    "reference" to (ref is KtNameReferenceExpression || (ref as? KtDotQualifiedExpression)?.selectorExpression is KtNameReferenceExpression),
                    "variable" to access?.name?.asString(),"isVal" to access?.isVal)
            }
            val block=if (tags.isEmpty()) null else call.getParentOfType<KtLambdaExpression>(true)
            val outer=block?.getParentOfType<KtCallExpression>(true)
            val parent=outer?.resolveToCall()?.singleFunctionCallOrNull()
            val parameter=parent?.valueArgumentMapping?.entries?.firstOrNull { KtPsiUtil.deparenthesize(it.key)==block }?.value
            val owner=call.getParentOfType<KtNamedFunction>(true)
            val captures=block?.bodyExpression?.let { body->
                PsiTreeUtil.findChildrenOfType(call,KtNameReferenceExpression::class.java).any { ref->
                    val decl=ref.resolveToCall()?.singleVariableAccessCall()?.signature?.symbol?.psi
                        ?: return@any false
                    PsiTreeUtil.isAncestor(body,decl,true) && !PsiTreeUtil.isAncestor(call,decl,false)
                }
            } ?: false
            calls.add(mapOf("name" to name, "id" to id, "package" to file.packageFqName.asString(),
                "declaration" to target?.psi?.containingFile?.name,"anchor" to anchor(callee),"annotations" to tags,
                "arguments" to args,"parameters" to params.map { it.name.asString() },
                "ownerAnnotations" to if (owner==null || tags.isEmpty()) emptyMap() else annotations(owner.symbol.annotations,spec.callAnnotations),
                "direct" to (block?.bodyExpression?.statements?.contains(call)==true),
                "capturesLocal" to captures,
                "parentResolved" to outer?.let { parent!=null },
                "parentParameter" to (parameter?.returnType as? KaClassType)?.classId?.asFqNameString(),
                "parentResult" to (parent?.signature?.returnType as? KaClassType)?.classId?.asFqNameString()))
        }
    }
    val snapshot=Gson().toJsonTree(mapOf("classes" to classes,"calls" to calls)).asJsonObject
    return EditorRequest(module,anchors,snapshot)
}
