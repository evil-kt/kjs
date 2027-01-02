@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
package dev.kjs.query

import com.google.gson.JsonParser
import com.intellij.codeInsight.completion.CompletionService
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.readAction
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiManager
import com.intellij.psi.impl.source.tree.injected.InjectedLanguageEditorUtil
import kotlinx.coroutines.*
import org.jetbrains.kotlin.psi.KtCodeFragment
import java.io.File

// The external fixture owns the host syntax. Run with the production
// importer, module, dependency jars, editor worker and language injections.
internal suspend fun verifyEmbedded(project:Project,root:File,sync:ProjectSync) {
    val plans = JsonParser.parseString(root.resolve("embedded-test.json").readText()).asJsonObject
    val manager = InjectedLanguageManager.getInstance(project)
    val psi = PsiDocumentManager.getInstance(project)
    suspend fun host(path:String) = readAction {
        val file = checkNotNull(LocalFileSystem.getInstance().findFileByIoFile(root.resolve(path)))
        checkNotNull(PsiManager.getInstance(project).findFile(file))
    }
    plans["passthrough"]?.let {
        val file = host(it.asString)
        check(readAction { sync.embedded.get(file)==null })
    }
    for (item in plans.getAsJsonArray("documents")) {
        val test = item.asJsonObject
        val file = host(test["file"].asString)
        val doc = readAction { checkNotNull(psi.getDocument(file)) }
        val editor = withContext(Dispatchers.EDT) { EditorFactory.getInstance().createEditor(doc, project) }
        val original = doc.text
        val target = test["target"].asString
        val members = test.getAsJsonArray("members").map { it.asString }
        val change = test.getAsJsonArray("change").map { it.asString }
        suspend fun edit(text:String) {
            withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
                psi.commitDocument(doc)
            }
            withTimeout(20000) {
                while (!readAction { sync.embedded.get(file)?.source==text }) {
                    check(sync.failure==null) { sync.failure.orEmpty() }
                    delay(60)
                }
            }
        }
        suspend fun verify():Set<String> {
            val text = doc.text
            val offset = text.lastIndexOf(target)+target.indexOf('.')+1
            val fragment = readAction {
                checkNotNull(sync.embedded.get(file)) { "No embedded model for "+file.name }
                val injected = test.getAsJsonArray("regions").map { sample ->
                    val start=text.indexOf(sample.asString.replace(change[0], if (text == original) change[0] else change[1]))
                    check(start>=0) { "Missing "+sample }
                    manager.findInjectedElementAt(file,start)?.containingFile
                }
                val kt = checkNotNull(injected.first() as? KtCodeFragment) { "No fragment: "+injected }
                check(injected.all { it===kt }) { "Split fragments: "+injected }
                kt
            }
            val injectedEditor=withContext(Dispatchers.EDT) {
                editor.caretModel.moveToOffset(offset)
                InjectedLanguageEditorUtil.getEditorForInjectedLanguageNoCommit(editor,file)
            }
            return readAction {
                val at=fragment.text.lastIndexOf(target)+target.indexOf('.')+1
                val targetElement=EmbeddedKotlinNavigation().getGotoDeclarationTargets(fragment.findElementAt(at+1),at+1,injectedEditor)?.singleOrNull()
                val property=checkNotNull(targetElement) { "Unresolved $target" }
                check(manager.injectedToHost(property,property.textOffset)==text.indexOf(test["declaration"].asString))
                val parameters=editorParameters(fragment,injectedEditor,at,fragment.copy() as KtCodeFragment)
                val names=linkedSetOf<String>()
                CompletionService.getCompletionService().getVariantsFromContributors(parameters,null) {
                    names+=it.lookupElement.lookupString
                }
                println("[embedded] "+file.name+" "+fragment.javaClass.simpleName+" completion "+names.take(12))
                names
            }
        }
        try {
            check(verify().containsAll(members))
            edit(original.replace(change[0],change[1]))
            val updated=verify()
            check(test["added"].asString in updated && test["removed"].asString !in updated)
            edit(original)
            check(verify().containsAll(members))
            println("[embedded] "+file.name+" navigation, unsaved change and undo passed")
        } finally {
            withContext(Dispatchers.EDT) { EditorFactory.getInstance().releaseEditor(editor) }
        }
    }
}
