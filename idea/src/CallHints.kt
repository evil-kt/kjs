package dev.kjs.query

import com.google.gson.JsonObject
import com.intellij.codeInsight.completion.*
import com.intellij.codeInsight.lookup.LookupElementBuilder
import com.intellij.lang.parameterInfo.*
import com.intellij.model.Pointer
import com.intellij.openapi.module.ModuleUtilCore
import com.intellij.openapi.util.text.StringUtil
import com.intellij.platform.backend.documentation.*
import com.intellij.platform.backend.presentation.TargetPresentation
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiFile
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

internal data class HintParameter(val name:String,val type:String,val optional:Boolean,val rest:Boolean,
    val keys:List<String>,val array:Boolean,val callback:List<String>) {
    fun label():String {
        val detail=if (callback.isNotEmpty() && "=>" !in type) " ("+callback.joinToString()+")" else ""
        return (if (rest) "vararg " else "") + name + (if (optional) "?" else "") + ": " + type + detail
    }
    fun accepts(arg:KtExpression?):Boolean {
        val value=arg as? KtStringTemplateExpression
        if (value!=null && !value.hasInterpolation() && keys.isNotEmpty() && !array)
            return value.entries.joinToString("") { it.text } in keys
        return when(type.removeSuffix(" | undefined")) {
            "number" -> value==null && arg !is KtLambdaExpression
            "string" -> arg !is KtConstantExpression && arg !is KtLambdaExpression
            "boolean" -> value==null && (arg !is KtConstantExpression || arg.text=="true" || arg.text=="false")
            else -> true
        }
    }
}

internal data class CallHint(val kotlin:String, val signature:String, val docs:String,val params:List<HintParameter>) {
    fun accepts(args:List<KtValueArgument>):Boolean = args.withIndex().all { (index,arg) ->
        val parameter=params.getOrNull(index) ?: params.lastOrNull()?.takeIf { it.rest }
        parameter?.accepts(arg.getArgumentExpression()) ?: (arg.getArgumentExpression()==null)
    }
}

internal fun readHints(record:JsonObject):Map<String,List<CallHint>> =
    record.getAsJsonObject("callHints")?.entrySet()?.associate { (key,items) ->
        key to items.asJsonArray.map { raw ->
            val item=raw.asJsonObject
            CallHint(item["kotlin"].asString,item["signature"].asString,item["documentation"].asString,
                item.getAsJsonArray("parameters").map { value ->
                    val p=value.asJsonObject
                    HintParameter(p["name"].asString,p["type"].asString,p["optional"].asBoolean,p["rest"].asBoolean,
                        p.getAsJsonArray("keys").map { it.asString },p["array"].asBoolean,
                        p.getAsJsonArray("callback")?.map { it.asJsonObject["name"].asString+": "+it.asJsonObject["type"].asString }.orEmpty())
                })
        }
    }.orEmpty()

private fun PsiElement.hints():Map<String,List<CallHint>> {
    val sync=project.getServiceIfCreated(ProjectSync::class.java) ?: return emptyMap()
    return sync.hintsFor(ModuleUtilCore.findModuleForPsiElement(containingFile.originalFile)?.name)
}

internal fun KtCallExpression.hintsForCall():List<CallHint> {
    val file=containingKtFile
    val ref=calleeExpression as? KtNameReferenceExpression ?: return emptyList()
    if ((parent as? KtQualifiedExpression)?.selectorExpression===this) return emptyList()
    val name=ref.getReferencedName()
    val all=hints()
    val imports=file.importDirectives
    val named=imports.filter { it.importedName?.asString()==name }
    val keys=if (named.isNotEmpty()) named.mapNotNull { it.importedFqName?.asString() }
        else imports.filter { it.isAllUnder }.mapNotNull { it.importedFqName?.asString()?.plus("."+name) }
    return keys.mapNotNull { all[it] }.singleOrNull().orEmpty()
}

private fun owner(file:PsiFile,offset:Int):KtValueArgumentList? {
    val element=file.findElementAt((offset-1).coerceAtLeast(0)) ?: return null
    return generateSequence(element) { it.parent }.filterIsInstance<KtValueArgumentList>().firstOrNull {
        (it.parent as? KtCallExpression)?.hintsForCall()?.isNotEmpty()==true
    }
}

internal class TsParameterInfo : ParameterInfoHandler<KtValueArgumentList,CallHint> {
    override fun findElementForParameterInfo(context:CreateParameterInfoContext):KtValueArgumentList? {
        val list=owner(context.file,context.offset) ?: return null
        context.itemsToShow=(list.parent as KtCallExpression).hintsForCall().toTypedArray()
        return list
    }
    override fun showParameterInfo(element:KtValueArgumentList,context:CreateParameterInfoContext) {
        context.showHint(element,element.textRange.startOffset,this)
    }
    override fun findElementForUpdatingParameterInfo(context:UpdateParameterInfoContext)=owner(context.file,context.offset)
    override fun updateParameterInfo(element:KtValueArgumentList,context:UpdateParameterInfoContext) {
        if (context.parameterOwner!==element) return context.removeHint()
        val index=element.node.getChildren(null).count { it.elementType==KtTokens.COMMA && it.startOffset<context.offset }
        context.setCurrentParameter(index)
        context.objectsToView.forEachIndexed { i,value ->
            if (value is CallHint) context.setUIComponentEnabled(i,value.accepts(element.arguments) &&
                (index<value.params.size || index==0 || value.params.lastOrNull()?.rest==true))
        }
    }
    override fun updateUI(hint:CallHint?,context:ParameterInfoUIContext) {
        if (hint==null) return
        val parts=hint.params.map { it.label() }
        val index=context.currentParameterIndex
        val start=if (index in parts.indices) parts.take(index).sumOf { it.length+2 } else -1
        context.setupUIComponentPresentation(parts.joinToString().ifEmpty { "()" },start,
            if (start<0) -1 else start+parts[index].length,!context.isUIComponentEnabled,false,false,context.defaultParameterColor)
    }
}

internal class TsLiteralKeys : CompletionContributor() {
    override fun fillCompletionVariants(parameters:CompletionParameters,result:CompletionResultSet) {
        val literal=parameters.position.getParentOfType<KtStringTemplateExpression>(false) ?: return
        var arg=literal.parent as? KtValueArgument ?: return
        var call=arg.getParentOfType<KtCallExpression>(true) ?: return
        val array=call.calleeExpression?.text=="arrayOf"
        if (array) {
            arg=call.parent as? KtValueArgument ?: return
            call=arg.getParentOfType<KtCallExpression>(true) ?: return
        }
        val args=call.valueArguments
        val index=args.indexOf(arg)
        val keys=call.hintsForCall().filter { it.accepts(args.take(index.coerceAtLeast(0))) }
            .mapNotNull { it.params.getOrNull(index) }.filter { it.array==array }.flatMap { it.keys }.distinct()
        for (key in keys) result.addElement(LookupElementBuilder.create(key).withTypeText("TypeScript",true))
        if (keys.isNotEmpty()) result.stopHere()
    }
}

internal data class HintDoc(val name:String,val hints:List<CallHint>):DocumentationTarget {
    override fun createPointer()=Pointer.hardPointer(this)
    override fun computePresentation()=TargetPresentation.builder(name).presentation()
    internal fun html():String {
        fun escape(text:String)=StringUtil.escapeXmlEntities(text)
        return "<div class='definition'><pre>"+escape(hints.first().kotlin)+"</pre></div>"+
            hints.joinToString("") { "<pre>"+escape(it.signature)+"</pre><p>"+escape(it.docs)+"</p>" }
    }
    override fun computeDocumentation()=DocumentationResult.documentation(html())
}

internal class TsDocumentation : PsiDocumentationTargetProvider {
    override fun documentationTarget(element:PsiElement,originalElement:PsiElement?):DocumentationTarget? {
        val declaration=element as? KtNamedDeclaration ?: return null
        val name=declaration.fqName?.asString() ?: return null
        val hints=declaration.hints()[name]?.takeIf { it.isNotEmpty() } ?: return null
        return HintDoc(name,hints)
    }
}
