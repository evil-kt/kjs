package dev.kjs.webstorm

import com.intellij.codeInsight.AutoPopupController
import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer
import com.intellij.codeInsight.lookup.LookupManager
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.ide.trustedProjects.TrustedProjectsListener
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.*
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ReadConstraint
import com.intellij.openapi.application.constrainedReadAction
import com.intellij.openapi.application.readAction
import com.intellij.openapi.application.writeAction
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ProjectFileIndex
import com.intellij.openapi.startup.ProjectActivity
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.text.StringUtil
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiFile
import com.intellij.psi.PsiFileFactory
import com.intellij.psi.xml.XmlFile
import com.intellij.psi.xml.XmlTag
import kotlinx.coroutines.*
import org.jetbrains.kotlin.idea.KotlinFileType
import org.jetbrains.kotlin.psi.KtFile
import java.io.File
import java.util.concurrent.ConcurrentHashMap

private data class Published(val stamp: Long, val view: EditorView, val report: Report? = null)
private data class LibraryLinks(val source: String, val targets: Map<String, JsDeclaration?>)

private fun kjsRoot(project: Project, file: VirtualFile): File? {
    if (!file.isInLocalFileSystem || !TrustedProjects.isProjectTrusted(project)) return null
    val content = ProjectFileIndex.getInstance(project).getContentRootForFile(file) ?: return null
    var dir = file.parent
    while (dir != null) {
        if (dir.findChild("kotlin.json")?.isDirectory == false) return File(dir.path)
        if (dir == content) break
        dir = dir.parent
    }
    return null
}

internal fun isKotlinVue(file: PsiFile?): Boolean {
    if (file !is XmlFile || file.fileType.name != "Vue.js") return false
    val script = file.document?.children?.filterIsInstance<XmlTag>()?.singleOrNull { it.localName == "script" }
        ?: return false
    val lang = script.getAttributeValue("lang")
    return script.getAttribute("src") == null && (lang == "kotlin" || lang == "kjs")
}

class VueStartup : ProjectActivity, DumbAware {
    override suspend fun execute(project: Project) {
        withContext(Dispatchers.EDT) { project.service<Documents>().watchOpenVueFiles() }
    }
}

@Service(Service.Level.PROJECT)
internal class Documents(private val project: Project, private val scope: CoroutineScope) : Disposable {
    private val log = Logger.getInstance(Documents::class.java)
    private val opened = ConcurrentHashMap<VirtualFile, Watch>()

    init {
        ApplicationManager.getApplication().messageBus.connect(this).subscribe(TrustedProjectsListener.TOPIC,
            object : TrustedProjectsListener {
                override fun onProjectTrusted(project: Project) {
                    if (project === this@Documents.project) scope.launch(Dispatchers.EDT) { watchOpenVueFiles() }
                }

                override fun onProjectUntrusted(project: Project) {
                    if (project === this@Documents.project) {
                        for (file in opened.keys) opened.remove(file)?.let { Disposer.dispose(it) }
                    }
                }
            })
        project.messageBus.connect(this).subscribe(FileEditorManagerListener.FILE_EDITOR_MANAGER, object : FileEditorManagerListener {
            override fun fileOpened(source: FileEditorManager, file: VirtualFile) = watchVue(file)

            override fun fileClosed(source: FileEditorManager, file: VirtualFile) {
                if (!source.isFileOpen(file)) opened.remove(file)?.let { Disposer.dispose(it) }
            }
        })
    }

    fun watchOpenVueFiles() {
        FileEditorManager.getInstance(project).openFiles.forEach(::watchVue)
    }

    private fun watchVue(file: VirtualFile) {
        if (file.extension != "vue" || opened.containsKey(file)) return
        val root = kjsRoot(project, file) ?: return
        val doc = FileDocumentManager.getInstance().getDocument(file) ?: return
        enable(root, doc)
    }

    fun current(file: PsiFile): Report? = snapshot(file)?.report
    fun editorView(file: PsiFile): EditorView? = snapshot(file)?.view
    fun declaration(file: PsiFile, signature: String): JsDeclaration? {
        val source = file.originalFile.virtualFile ?: return null
        val links = opened[source]?.links ?: return null
        return if (links.source == source.path) links.targets[signature] else null
    }

    private fun snapshot(file: PsiFile): Published? {
        val watch = opened[file.originalFile.virtualFile ?: return null] ?: return null
        val snapshot = watch.published ?: return null
        return snapshot.takeIf { it.stamp == watch.document.modificationStamp && TrustedProjects.isProjectTrusted(project) }
    }

    // Watching a document only installs a listener. Check Vue's committed PSI
    // before running any project code, including after an unsaved lang edit.
    fun enable(root: File, document: Document) {
        if (!TrustedProjects.isProjectTrusted(project)) return
        val file = FileDocumentManager.getInstance().getFile(document) ?: return
        opened.remove(file)?.let { Disposer.dispose(it) }
        val watch = Watch(root, file, document)
        Disposer.register(this, watch)
        opened[file] = watch
        document.addDocumentListener(watch, watch)
        val editor = FileEditorManager.getInstance(project).selectedTextEditor
        val caret = editor?.takeIf { it.document === document }?.caretModel?.offset
        watch.refresh(caret?.takeIf { document.charsSequence.getOrNull(it - 1) == '.' })
    }

    private inner class Watch(val root: File, val file: VirtualFile, val document: Document) : DocumentListener, Disposable {
        private val vue = file.extension == "vue"
        @Volatile var published: Published? = null
        @Volatile var links: LibraryLinks? = null
        // A transient edit can invalidate the snapshot while the editor still
        // holds the old injection. Drop it when the script language changes.
        @Volatile private var active = false
        private var job: Job? = null

        override fun documentChanged(event: DocumentEvent) {
            val previous = published?.takeIf { it.stamp == event.oldTimeStamp }
            val view = previous?.view?.afterEdit(document.charsSequence, event.offset, event.oldFragment, event.newFragment)
            published = view?.let { Published(document.modificationStamp, it) }
            refresh(event.offset + event.newLength, deleted = event.newLength == 0)
        }

        fun refresh(caret: Int?, deleted: Boolean = false) {
            job?.cancel()
            val stamp = document.modificationStamp
            val path = file.path
            fun current() = !project.isDisposed && file.isValid && file.path == path && opened[file] === this &&
                document.modificationStamp == stamp && TrustedProjects.isProjectTrusted(project)

            val dot = caret?.let { document.charsSequence.memberDot(it) }
            val cached = dot != null && !published?.view?.members?.get(dot).isNullOrEmpty()
            fun suggestMembers() {
                if (dot == null || !current() || published?.view?.members?.get(dot).isNullOrEmpty()) return
                val editor = FileEditorManager.getInstance(project).selectedTextEditor ?: return
                if (editor.document !== document || editor.caretModel.caretCount != 1 ||
                    editor.caretModel.offset != caret || editor.selectionModel.hasSelection()) return
                val lookup = LookupManager.getActiveLookup(editor)
                if (lookup != null) {
                    // The first projection may have arrived after Vue opened
                    // its JavaScript lookup. Leave any user selection alone.
                    if (cached || !lookup.isCompletion || lookup.isSelectionTouched || lookup.lookupStart != dot + 1) return
                    lookup.hideLookup(false)
                }
                AutoPopupController.getInstance(project).scheduleAutoPopup(editor) {
                    current() && !editor.isDisposed && editor.caretModel.offset == caret
                }
            }
            // WebStorm schedules completion for a typed dot, but not for a
            // backspace that exposes one. Let the caret settle after deletion.
            if (cached && deleted && caret == dot + 1) {
                ApplicationManager.getApplication().invokeLater { suggestMembers() }
            }
            job = scope.launch {
                delay(200)
                if (!current()) return@launch
                val eligible = if (!vue) file.extension == "kt" else
                    constrainedReadAction(ReadConstraint.withDocumentsCommitted(project)) {
                        current() && isKotlinVue(PsiDocumentManager.getInstance(project).getPsiFile(document)) &&
                            kjsRoot(project, file) == root
                    }
                if (!eligible && !active) return@launch
                val next = if (!eligible) null else try {
                    val text = document.immutableCharSequence.toString()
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
                            val report = frontend.analyze(kt, view)
                            Published(stamp, EditorView(view.model, report.members), report)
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
                        val stateChanged = active != (next != null)
                        val injectionChanged = stateChanged || published?.view?.model != next?.view?.model
                        published = next
                        active = next != null
                        if (!active) links = null
                        if (vue && injectionChanged) {
                            host.clearCaches()
                            InjectedLanguageManager.getInstance(project).dropFileCaches(host)
                        }
                        if (vue && stateChanged) log.info("kjs Vue analysis ${if (active) "enabled" else "disabled"} for ${file.name}")
                    }
                    DaemonCodeAnalyzer.getInstance(project).restart(host, this@Watch)
                    if (!cached) suggestMembers()
                }

                // Publish Kotlin results first. Resolve new library contracts in
                // one TS program, outside read actions and the navigation callback.
                val report = next?.report ?: return@launch
                val known = links?.takeIf { it.source == path }?.targets.orEmpty()
                val missing = report.signatures.filterNot(known::containsKey)
                if (missing.isEmpty() || !current()) return@launch
                try {
                    val found = runInterruptible(Dispatchers.IO) { jsDeclarations(root, File(path), missing) }
                    if (current()) links = LibraryLinks(path, known + found)
                } catch (cancel: CancellationException) {
                    throw cancel
                } catch (error: Exception) {
                    if (current()) log.warn("Could not resolve kjs TypeScript declarations for ${file.name}", error)
                }
            }
        }

        override fun dispose() { job?.cancel() }
    }

    override fun dispose() { opened.clear() }
}

class AnalyzeFile : AnAction() {
    override fun getActionUpdateThread() = ActionUpdateThread.BGT
    override fun update(e: AnActionEvent) {
        val project = e.project
        val file = e.getData(CommonDataKeys.VIRTUAL_FILE)
        e.presentation.isEnabledAndVisible = project != null && file?.extension == "kt" && kjsRoot(project, file) != null
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        val file = e.getData(CommonDataKeys.VIRTUAL_FILE)?.takeIf { it.extension == "kt" } ?: return
        val doc = FileDocumentManager.getInstance().getDocument(file) ?: return
        val root = kjsRoot(project, file) ?: return
        project.service<Documents>().enable(root, doc)
    }
}
