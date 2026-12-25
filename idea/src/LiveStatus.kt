package dev.kjs.query

import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.openapi.fileEditor.FileEditor
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.ui.EditorNotificationPanel
import com.intellij.ui.EditorNotificationProvider
import java.util.function.Function
import javax.swing.JComponent

// Only slow refreshes or unavailable projections need an editor banner.
// A retry uses the current document, never saves it on the user's behalf.
class LiveStatus : EditorNotificationProvider {
    override fun collectNotificationData(project:Project,file:VirtualFile):Function<in FileEditor,out JComponent>? {
        if (file.extension !in setOf("kt","ts","tsx","mts","cts","js","mjs","cjs","jsx","vue")) return null
        val sync = project.getServiceIfCreated(ProjectSync::class.java) ?: return null
        val live = sync.live
        if (!live.tracks(file.path)) return null
        val issue = live.failure ?: sync.references.failure
        if (issue==null && !live.updating) return null
        return Function { editor ->
            EditorNotificationPanel(editor).apply {
                setText(if (issue==null) "kjs is updating TypeScript declarations…"
                    else "kjs · TypeScript declarations may be stale. "+issue.take(180))
                if (issue!=null) {
                    createActionLabel("Retry", Runnable { live.retry() })
                    createActionLabel("Sync kjs Project", Runnable {
                        if (TrustedProjects.isProjectTrusted(project)) project.appRoot()?.let(sync::start)
                    })
                }
            }
        }
    }
}
