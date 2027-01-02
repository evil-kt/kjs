package dev.kjs.webstorm

import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.ide.trustedProjects.TrustedProjectsListener
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.*
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.readAction
import com.intellij.openapi.application.writeAction
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ProjectFileIndex
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.text.StringUtil
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiFile
import com.intellij.psi.PsiFileFactory
import kotlinx.coroutines.*
import org.jetbrains.kotlin.idea.KotlinFileType
import org.jetbrains.kotlin.psi.KtFile
import java.io.File
import java.util.concurrent.ConcurrentHashMap

internal data class Published(val stamp: Long, val model: Model, val report: Report)

@Service(Service.Level.PROJECT)
internal class Documents(private val project: Project, private val scope: CoroutineScope) : Disposable {
    private val opened = ConcurrentHashMap<VirtualFile, Watch>()

    init {
        ApplicationManager.getApplication().messageBus.connect(this).subscribe(TrustedProjectsListener.TOPIC,
            object : TrustedProjectsListener {
                override fun onProjectUntrusted(project: Project) {
                    if (project === this@Documents.project) {
                        for (file in opened.keys) opened.remove(file)?.let { Disposer.dispose(it) }
                    }
                }
            })
        project.messageBus.connect(this).subscribe(FileEditorManagerListener.FILE_EDITOR_MANAGER, object : FileEditorManagerListener {
            override fun fileClosed(source: FileEditorManager, file: VirtualFile) {
                opened.remove(file)?.let { Disposer.dispose(it) }
            }
        })
    }

    fun current(file: PsiFile): Published? {
        val watch = opened[file.originalFile.virtualFile ?: return null] ?: return null
        val snapshot = watch.published ?: return null
        return snapshot.takeIf { it.stamp == watch.document.modificationStamp && TrustedProjects.isProjectTrusted(project) }
    }

    // Explicit opt-in per physical document. Never invoke project JavaScript from
    // the injector, completion callback, write action or an untrusted project.
    fun enable(root: File, document: Document) {
        if (!TrustedProjects.isProjectTrusted(project)) return
        val file = FileDocumentManager.getInstance().getFile(document) ?: return
        opened.remove(file)?.let { Disposer.dispose(it) }
        val watch = Watch(root, file, document)
        Disposer.register(this, watch)
        opened[file] = watch
        document.addDocumentListener(watch, watch)
        watch.refresh()
    }

    private inner class Watch(val root: File, val file: VirtualFile, val document: Document) : DocumentListener, Disposable {
        @Volatile var published: Published? = null
        private var job: Job? = null

        override fun documentChanged(event: DocumentEvent) = refresh()

        fun refresh() {
            job?.cancel()
            val stamp = document.modificationStamp
            val path = file.path
            fun current() = !project.isDisposed && file.isValid && file.path == path && opened[file] === this &&
                document.modificationStamp == stamp && TrustedProjects.isProjectTrusted(project)
            job = scope.launch {
                delay(200)
                if (!current()) return@launch
                val text = document.immutableCharSequence.toString()
                val next = try {
                    val view = runInterruptible(Dispatchers.IO) {
                        val source = File(path)
                        if (!source.toPath().toRealPath().startsWith(root.toPath().toRealPath()) || !current()) return@runInterruptible null
                        projectSource(root, source, text)
                    }
                    if (view != null && current()) {
                        val frontend = withContext(Dispatchers.IO) { MetadataFrontend(view.model.libraries) }
                        readAction {
                            val kt = PsiFileFactory.getInstance(project).createFileFromText("Draft.kt",
                                KotlinFileType.INSTANCE, view.code) as KtFile
                            Published(stamp, view.model, frontend.analyze(kt, view))
                        }
                    } else null
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (error: Exception) {
                    if (current()) NotificationGroupManager.getInstance().getNotificationGroup("kjs.webstorm")
                        .createNotification("kjs preview", StringUtil.escapeXmlEntities(error.message ?: error.javaClass.name), NotificationType.WARNING)
                        .notify(project)
                    null
                }
                withContext(Dispatchers.EDT) {
                    if (!current()) return@withContext
                    val host = PsiDocumentManager.getInstance(project).getPsiFile(document) ?: return@withContext
                    writeAction {
                        if (!current()) return@writeAction
                        published = next
                        if (file.extension == "vue") {
                            host.clearCaches()
                            InjectedLanguageManager.getInstance(project).dropFileCaches(host)
                        }
                    }
                    DaemonCodeAnalyzer.getInstance(project).restart(host, this@Watch)
                }
            }
        }

        override fun dispose() { job?.cancel() }
    }

    override fun dispose() { opened.clear() }
}

class AnalyzeFile : AnAction() {
    private fun root(project: Project, file: VirtualFile): File? {
        if (!file.isInLocalFileSystem || file.extension !in setOf("kt", "vue") ||
            !TrustedProjects.isProjectTrusted(project)) return null
        val content = ProjectFileIndex.getInstance(project).getContentRootForFile(file) ?: return null
        var dir = file.parent
        while (dir != null) {
            if (dir.findChild("kotlin.json") != null) return File(dir.path)
            if (dir == content) break
            dir = dir.parent
        }
        return null
    }

    override fun getActionUpdateThread() = ActionUpdateThread.BGT
    override fun update(e: AnActionEvent) {
        val project = e.project
        val file = e.getData(CommonDataKeys.VIRTUAL_FILE)
        e.presentation.isEnabledAndVisible = project != null && file != null && root(project, file) != null
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        val file = e.getData(CommonDataKeys.VIRTUAL_FILE) ?: return
        val doc = FileDocumentManager.getInstance().getDocument(file) ?: return
        val root = root(project,file) ?: return
        project.service<Documents>().enable(root, doc)
    }
}
