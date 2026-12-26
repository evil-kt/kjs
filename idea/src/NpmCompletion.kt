package dev.kjs.query

import com.intellij.codeInsight.completion.CompletionContributor
import com.intellij.codeInsight.completion.CompletionParameters
import com.intellij.codeInsight.completion.CompletionResultSet
import com.intellij.codeInsight.lookup.LookupElementBuilder
import com.intellij.openapi.module.ModuleUtilCore
import com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType

internal data class NpmModule(val path:String,val id:String,val names:List<String>)

class NpmCompletion : CompletionContributor() {
    override fun fillCompletionVariants(parameters:CompletionParameters,result:CompletionResultSet) {
        val name=parameters.position.parent as? KtNameReferenceExpression ?: return
        val file=parameters.originalFile as? KtFile ?: return
        if (name.getParentOfType<KtImportDirective>(true)!=null || name.getParentOfType<KtPackageDirective>(true)!=null ||
            name.parent is KtUserType || name.parent is KtValueArgumentName) return
        val expression=(name.parent as? KtCallExpression)?.takeIf { it.calleeExpression===name } ?: name
        if ((expression.parent as? KtQualifiedExpression)?.selectorExpression===expression) return
        val prefix=name.text.take((parameters.offset-name.textOffset).coerceAtLeast(0))
        if (prefix.isEmpty()) return
        val sync=file.project.getServiceIfCreated(ProjectSync::class.java) ?: return
        val imports=sync.npmFor(ModuleUtilCore.findModuleForPsiElement(file)?.name)
        val target=result.withPrefixMatcher(prefix)
        for (module in imports) for (escaped in module.names) {
            val symbol=escaped.removeSurrounding("`")
            if (!target.prefixMatcher.prefixMatches(symbol)) continue
            val path=module.path+"."+escaped
            target.addElement(LookupElementBuilder.create(path,symbol)
                .withTailText("  ("+module.id+")",true).withTypeText("npm",true)
                .withInsertHandler { ctx,_ ->
                    ctx.commitDocument()
                    val kt=ctx.file as? KtFile ?: return@withInsertHandler
                    val existing=kt.importDirectives.firstOrNull {
                        it.importedFqName?.asString()==path.replace("`","") && !it.isAllUnder
                    }
                    val declarations=PsiTreeUtil.findChildrenOfType(kt,KtNamedDeclaration::class.java).mapNotNull { it.name }
                    val occupied=declarations.toSet()+kt.importDirectives.mapNotNull { it.importedName?.asString() }
                    val alias=when {
                        existing!=null -> existing.aliasName ?: escaped
                        symbol !in occupied -> escaped
                        else -> {
                            val stem=module.id.substringAfterLast('/').replace(Regex("[^a-zA-Z0-9_]"),"")
                            val base=(stem.takeIf { it.firstOrNull()?.isLetter()==true } ?: "npm")+symbol.replaceFirstChar { it.uppercase() }
                            generateSequence(1){ it+1 }.map { if (it==1) base else base+it }.first { it !in occupied }
                        }
                    }
                    val at=kt.importDirectives.lastOrNull()?.textRange?.endOffset
                        ?: kt.packageDirective?.textRange?.endOffset ?: kt.fileAnnotationList?.textRange?.endOffset ?: 0
                    val start=ctx.startOffset
                    if (alias!=symbol) ctx.document.replaceString(start,ctx.tailOffset,alias)
                    if (existing==null) {
                        val text=(if (at>0) "\n" else "")+"import "+path+
                            (if (alias==escaped) "" else " as "+alias)+(if (at==0) "\n" else "")
                        ctx.document.insertString(at,text)
                    }
                    ctx.commitDocument()
                })
        }
        // Native Kotlin contributors still provide lexical and indexed symbols.
    }
}
