package dev.kjs.query

import com.intellij.injected.editor.EditorWindow
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.Project
import com.intellij.refactoring.rename.PsiElementRenameHandler
import com.intellij.refactoring.rename.Renamer
import com.intellij.refactoring.rename.RenamerFactory
import com.intellij.refactoring.util.CommonRefactoringUtil

// Participate in the platform Rename action. A JS-local refactoring can
// coexist with this target (e.g. the local name in a shorthand binding).
class KjsPropertyRenamers : RenamerFactory {
    override fun createRenamers(context:DataContext):Collection<Renamer> {
        val project = CommonDataKeys.PROJECT.getData(context) ?: return emptyList()
        val links = project.links() ?: return emptyList()
        val data = links.current ?: return emptyList()
        val editor = CommonDataKeys.EDITOR.getData(context) ?: return emptyList()
        // Volar mappings and the digest are in physical .vue coordinates.
        val host = (editor as? EditorWindow)?.delegate ?: editor
        if (host.isDisposed || host.isViewer || host.project !== project) return emptyList()
        val doc = host.document
        val file = FileDocumentManager.getInstance().getFile(doc) ?: return emptyList()
        if (!file.isWritable || file.path !in data.byFile || host.caretModel.caretCount!=1) return emptyList()
        val caret = host.caretModel.currentCaret
        val hit = data.at(file.path,caret.offset) ?: return emptyList()
        if (caret.hasSelection() && (caret.selectionStart<hit.start || caret.selectionEnd>hit.end)) return emptyList()
        if (hit.start<0 || hit.end>doc.textLength || doc.charsSequence.substring(hit.start,hit.end)!=hit.key.name)
            return emptyList()
        if (links.renameTarget(data,hit)==null) return emptyList()
        return listOf(PropertyRename(project,host,hit,data.revision))
    }

    // A chooser can outlive the index that produced it. Keep a value key
    // only, then resolve again before handing control to the Kotlin plugin.
    private class PropertyRename(
        val project:Project, val editor:Editor, val use:SourceUse, val revision:Long
    ) : Renamer {
        override fun getPresentableText() = "Rename Kotlin property '${use.key.owner}.${use.key.name}'"

        override fun performRename() {
            if (project.isDisposed || editor.isDisposed) return
            val links = project.links() ?: return
            val data = links.current
            val path = FileDocumentManager.getInstance().getFile(editor.document)?.path
            val target = if (data?.revision==revision && path==use.file &&
                data.at(path,editor.caretModel.offset)==use) links.renameTarget(data,use) else null
            if (target==null) {
                CommonRefactoringUtil.showErrorHint(project,editor,
                    "The Kotlin reference changed. Retry after indexing.",presentableText,null)
                return
            }
            // Use the declaration's context. Passing the JS editor to the
            // Kotlin processor would give it an unrelated caret and scope.
            PsiElementRenameHandler.invoke(target,project,target,null)
        }
    }
}
