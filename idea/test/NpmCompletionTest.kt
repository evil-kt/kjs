package dev.kjs.query

import com.intellij.codeInsight.completion.*
import com.intellij.codeInsight.lookup.LookupElement
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.readAction
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.project.Project
import com.intellij.psi.PsiDocumentManager
import kotlinx.coroutines.*
import org.jetbrains.kotlin.psi.KtFile

internal suspend fun verifyAutoImport(project:Project,file:KtFile):String {
    val manager=PsiDocumentManager.getInstance(project)
    val doc=readAction { checkNotNull(manager.getDocument(file)) }
    val editor=withContext(Dispatchers.EDT) { EditorFactory.getInstance().createEditor(doc,project) }
    val original=doc.text
    suspend fun edit(text:String)=withContext(Dispatchers.EDT) {
        WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
        manager.commitDocument(doc)
    }
    suspend fun choose(text:String):String {
        edit(text)
        val start=text.lastIndexOf("ref(0)")
        check(start>=0)
        val offset=start+3
        val items=readAction {
            val result=mutableListOf<LookupElement>()
            val params=editorParameters(file,editor,offset-1,file.copy() as KtFile)
            CompletionService.getCompletionService().getVariantsFromContributors(params,null) {
                if (it.lookupElement.lookupString=="ref") result.add(it.lookupElement)
            }
            result
        }
        val item=items.firstOrNull { it.`object`=="npm.vue.ref" } ?: error("Missing Vue ref in "+items)
        withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) {
                editor.caretModel.moveToOffset(offset)
                val offsets=OffsetMap(doc)
                offsets.addOffset(CompletionInitializationContext.START_OFFSET,start)
                offsets.addOffset(CompletionInitializationContext.SELECTION_END_OFFSET,offset)
                offsets.addOffset(CompletionInitializationContext.IDENTIFIER_END_OFFSET,offset)
                val context=InsertionContext(offsets,'\n',arrayOf(item),file,editor,false)
                context.tailOffset=offset
                item.handleInsert(context)
            }
            manager.commitDocument(doc)
        }
        return doc.text
    }
    try {
        val use="\nprivate fun preview(): Int = ref(0).value\n"
        val normal=choose(original+use)
        check("import npm.vue.ref\n" in normal)
        check(choose(normal)==normal)
        val alias=original.replace("import npm.vue.capitalize","import npm.vue.capitalize\nimport npm.vue.ref as stateOf")
        check(choose(alias+use)==alias+use.replace("ref(0)","stateOf(0)"))
        val conflict=choose(original+"\nprivate fun ref(x:Int) = x\n"+use)
        check("import npm.vue.ref as vueRef" in conflict && "vueRef(0).value" in conflict)
        println("[shelf] npm auto-import, repeat choice, alias and Kotlin conflict passed")
        edit(normal)
        return normal
    } finally {
        withContext(Dispatchers.EDT) { EditorFactory.getInstance().releaseEditor(editor) }
    }
}
