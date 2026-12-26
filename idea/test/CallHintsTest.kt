package dev.kjs.query

import com.intellij.lang.parameterInfo.CreateParameterInfoContext
import com.intellij.lang.parameterInfo.LanguageParameterInfo
import com.intellij.openapi.application.smartReadAction
import com.intellij.platform.backend.documentation.PsiDocumentationTargetProvider
import com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.idea.references.mainReference
import org.jetbrains.kotlin.psi.*
import java.lang.reflect.Proxy

internal suspend fun checkCallHints(file:KtFile, name:String) = smartReadAction(file.project) {
    val call=PsiTreeUtil.findChildrenOfType(file,KtCallExpression::class.java).first { it.calleeExpression?.text==name }
    val list=checkNotNull(call.valueArgumentList)
    val handlers=LanguageParameterInfo.INSTANCE.allForLanguage(file.language)
    val handler=handlers.filterIsInstance<TsParameterInfo>().single()
    val type=CreateParameterInfoContext::class.java
    var shown=emptyList<CallHint>()
    val context=Proxy.newProxyInstance(type.classLoader,arrayOf(type)) { _,method,args->
        when(method.name) {
            "getFile" -> file
            "getOffset" -> list.textRange.startOffset+1
            "setItemsToShow" -> { shown=(args!![0] as Array<*>).filterIsInstance<CallHint>();null }
            else -> null
        }
    } as CreateParameterInfoContext
    check(handler.findElementForParameterInfo(context)===list)
    if (name=="select") {
        val params=shown.single().params
        check(params.first().keys.containsAll(listOf("title","author","key")))
        check(params.last().label().contains("book: Pick<Book, K>"))
    } else {
        check(shown.size==2 && shown.count { it.accepts(list.arguments) }==1)
        val reference=call.calleeExpression as KtNameReferenceExpression
        val declaration=checkNotNull(reference.mainReference.resolve())
        val provider=PsiDocumentationTargetProvider.EP_NAME.extensionList.filterIsInstance<TsDocumentation>().single()
        val doc=checkNotNull(provider.documentationTarget(declaration,reference) as? HintDoc).html()
        check("external fun ref" in doc && "ref&lt;T&gt;" in doc && "Takes an inner value" in doc) { doc }
        val watch=file.project.getService(ProjectSync::class.java).hintsFor(null).getValue("npm.vue.watch")
        check(watch.size>=2 && watch.all { it.params.last().optional })
        check(watch.any { it.params[1].label().contains("oldValue") })
    }
    println("[shelf] parameter info and signatures for "+name+": "+shown.size)
}
