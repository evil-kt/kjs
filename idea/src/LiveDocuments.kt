package dev.kjs.query

import com.intellij.lang.ASTNode
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.command.CommandProcessor
import com.intellij.openapi.editor.Document
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.ExternalChangeActionUtil
import com.intellij.psi.PsiDocumentManager

// The JavaScript plugin is optional. A service implementing this interface
// owns only the protocol documents it opened, never a user's editor window.
internal interface TypeScriptHost {
    fun localNode(): String?
    fun exportSignature(name: String, signature: String, count: Int, rest: Int, suspending: Boolean): String
    fun needsRegistration(view: LiveView): Boolean
    suspend fun update(views: List<LiveView>, consumers: Set<String>)
    suspend fun release(views: List<LiveView>)
}

internal class LiveView(val file: VirtualFile, val document: Document, val original:String) {
    var text = original
        private set
    // An external edit keeps this document out of the unsaved list. Keep
    // the parsed tree alive while it differs from the VFS, otherwise a
    // first PSI lookup may read an index built for different source text.
    private var draftTree: ASTNode? = null
    // An edit can arrive between the write action and the service request.
    // Only clear this flag after the server acknowledges the document.
    var pending = false

    // Mark this as an external, undo-transparent replacement. It is not an
    // unsaved project file. Save All, tsc, Vite and Gradle still see exactly
    // the original file. Pin the Document while its text differs from disk.
    fun replace(project:Project, next:String) {
        if (!file.isValid || document.text!=text || FileDocumentManager.getInstance().isDocumentUnsaved(document))
            throw PendingExport("Declaration changed externally. Sync the project.")
        if (next==text) return
        val psi = PsiDocumentManager.getInstance(project)
        if (draftTree==null) draftTree = psi.getPsiFile(document)?.node
        ApplicationManager.getApplication().runWriteAction(
            ExternalChangeActionUtil.externalDocumentChangeAction(Runnable {
                CommandProcessor.getInstance().runUndoTransparentAction {
                    document.replaceString(0,document.textLength,next)
                }
            })
        )
        psi.commitDocument(document)
        draftTree = if (next==original) null else psi.getPsiFile(document)?.node
        text = next
        pending = true
    }

    companion object {
        fun open(unit: LiveUnit, reloadFor: Project? = null): LiveView {
            val file = LocalFileSystem.getInstance().findFileByPath(unit.path)
                ?: throw PendingExport("Missing JS declaration " + unit.path)
            val manager = FileDocumentManager.getInstance()
            val document = manager.getDocument(file)
                ?: throw PendingExport("Cannot read " + file.name)
            if (reloadFor!=null && document.text!=unit.original && !manager.isDocumentUnsaved(document)) {
                manager.reloadFromDisk(document)
                PsiDocumentManager.getInstance(reloadFor).commitDocument(document)
            }
            if (document.text!=unit.original) throw PendingExport("Waiting for the current JS declaration")
            return LiveView(file,document,unit.original)
        }
    }
}
