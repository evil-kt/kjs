package dev.kjs.query

import com.google.gson.JsonObject
import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.readAction
import com.intellij.openapi.application.smartReadAction
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiManager
import com.intellij.refactoring.rename.inplace.InplaceRefactoring
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.jetbrains.kotlin.psi.KtPsiFactory
import java.io.File
import java.security.MessageDigest

// One producer per project, in the project service's coroutine scope. A
// generation owns the K2 source roots, compiler exports and reference worker.
internal class LiveDeclarations(
    private val project: Project, private val scope: CoroutineScope, private val references: SourceReferences
) {
    private data class Work(val child:Process, val revision:Long, val dirty:Set<String>, val modules:List<LiveModule>,
                            val projected:Map<String,LiveValues>)
    private val log = logger<LiveDeclarations>()
    private val wake = Channel<Unit>(Channel.CONFLATED)
    private val pending = linkedSetOf<String>()
    @Volatile private var waitingForEditor = emptySet<String>()
    @Volatile private var tracked = emptySet<String>()
    private val modules = linkedMapOf<String,LiveModule>()
    private val projected = mutableMapOf<String,LiveValues>()
    private val views = linkedMapOf<String,LiveView>()
    // Saving Kotlin replaces the producer but can keep the same TS service.
    // Serialize the last edit, close of the old handles and publication of
    // the saved baseline. Never wait on this mutex from reset() on the EDT.
    private val delivery = Mutex()
    private var active: Process? = null
    private var released = emptySet<String>()
    @Volatile private var owner:Process? = null
    @Volatile private var revision = 0L
    @Volatile var completed = 0L
        private set
    @Volatile var failure:String? = null
        private set
    @Volatile var updating = false
        private set
    @Volatile var lastAnalyzed = emptySet<String>()
        private set
    @Volatile var lastExports = 0
        private set
    @Volatile var published = 0L
        private set
    val requested get() = revision
    fun tracks(path:String) = path in tracked
    @Synchronized fun hasSource(path:String) = modules.values.any { path in it.baseline.sources }
    private val host get() = project.getService(TypeScriptHost::class.java)

    // Queue the existing snapshots before the first editor request. Running
    // retry() here would put another editing frame, FIR pass and EDT commit
    // between opening the consumer and registering its TS declarations.
    fun opening(path:String) {
        if (path in waitingForEditor || (viewsActive && path in tracked)) deliverPending(path)
    }

    fun serviceChanged() {
        // The TS service may be replaced during the first publication.
        // Inspect the views only after that publication releases delivery.
        deliverPending(null)
    }

    private fun deliverPending(path:String?) {
        val child = owner ?: return
        scope.launch(Dispatchers.Default) {
            try {
                delivery.withLock {
                    if (owner!==child || active!==child || views.isEmpty() || project.isDisposed ||
                        !TrustedProjects.isProjectTrusted(project)) return@withLock
                    val consumers = if (path!=null) setOf(path) else readAction {
                        FileEditorManager.getInstance(project).openFiles.mapTo(mutableSetOf()) { it.path }
                    }
                    if (consumers.isEmpty()) return@withLock
                    val inputs = synchronized(this@LiveDeclarations) {
                        modules.values.filter { module -> module.consumers.any { it in consumers } }
                    }
                    if (inputs.isEmpty()) return@withLock
                    val service = host ?: return@withLock
                    for (module in inputs) {
                        val deferred = module.units.mapNotNull { views[it.path] }.filter {
                            it.pending || it.text!=it.original && service.needsRegistration(it)
                        }
                        if (deferred.isEmpty()) continue
                        service.update(deferred,consumers.intersect(module.consumers))
                        if (owner!==child) return@withLock
                        deferred.forEach { it.pending = false }
                        waitingForEditor = waitingForEditor - module.consumers
                        published++
                        restartEditors(module.consumers,child)
                    }
                }
            } catch (e:CancellationException) {
                currentCoroutineContext().ensureActive()
                if (owner===child) retry()
            } catch (_:ProcessCanceledException) {
                currentCoroutineContext().ensureActive()
                if (owner===child) retry()
            } catch (e:PendingExport) {
                if (owner===child) report(e.message)
            } catch (e:Exception) {
                log.warn("Cannot deliver pending TypeScript declarations",e)
                if (owner===child) report("Cannot update TypeScript declarations. Sync the project.")
            }
        }
    }

    fun opened(path:String) {
        val process = owner ?: return
        if (path in waitingForEditor) {
            // An analysis can finish while the editor is opening.
            opening(path)
            return
        }
        if (path !in tracked || revision!=completed || viewsActive) return
        val targets = references.current?.byFile?.get(path)?.map { it.key }?.groupBy { it.module } ?: return
        val active = synchronized(this) { modules.toMap() }
        scope.launch(Dispatchers.Default) {
            try {
                smartReadAction(project) {
                    if (owner!==process || revision!=completed || viewsActive) return@smartReadAction
                    for ((name,keys) in targets) active[name]?.prepare(project,keys.toSet())
                }
            } catch (_:PendingExport) {
                // The user may already be typing. The live path will re-check.
            } catch (e:CancellationException) {
                throw e
            } catch (_:ProcessCanceledException) {
                return@launch
            } catch (e:Exception) {
                log.debug("Cannot prepare live TypeScript signatures",e)
            }
        }
    }
    @Volatile private var viewsActive = false

    init {
        scope.launch(Dispatchers.Default) {
            for (signal in wake) {
                // Collect the changes in one editing frame, including a
                // replace operation delivered as a remove and an insert.
                delay(16)
                wake.tryReceive()
                if (project.isDisposed) break
                delivery.withLock { changeOwner() }
                val work = synchronized(this@LiveDeclarations) {
                    val process = owner
                    if (process==null || pending.isEmpty()) null
                    else Work(process,revision,pending.toSet(),modules.values.toList(),projected.toMap())
                } ?: continue
                val slow = launch {
                    delay(550)
                    if (isCurrent(work)) {
                        updating = true
                        notifyEditors()
                    }
                }
                try {
                    delivery.withLock {
                        if (isCurrent(work)) {
                            changeOwner()
                            refresh(work)
                        }
                    }
                } catch (e:PendingExport) {
                    failed(work,e.message ?: "Incomplete Kotlin declarations")
                } catch (e:ProcessCanceledException) {
                    currentCoroutineContext().ensureActive()
                    if (isCurrent(work)) wake.trySend(Unit)
                } catch (e:CancellationException) {
                    currentCoroutineContext().ensureActive()
                    if (isCurrent(work)) wake.trySend(Unit)
                } catch (e:Exception) {
                    log.warn("Cannot update TypeScript declarations",e)
                    failed(work,"Cannot update TypeScript declarations. Sync the project.")
                } finally {
                    slow.cancelAndJoin()
                    if (updating) {
                        updating = false
                        notifyEditors()
                    }
                }
            }
        }
    }

    @Synchronized fun reset(child:Process?=null, participants:Set<String> = emptySet()) {
        waitingForEditor = emptySet()
        owner = child
        viewsActive = false
        tracked = participants
        revision++
        modules.clear()
        projected.clear()
        pending.clear()
        completed = revision
        report(null)
        wake.trySend(Unit)
    }

    @Synchronized fun projectValues(child:Process,module:String,next:LiveValues) {
        if (owner!==child || next==projected[module]) return
        val old=projected.put(module,next)
        if (module !in modules) return
        for (value in (old.orEmpty().values+next.values).flatten()) edited(value.source)
        if (old==null) for (unit in modules.getValue(module).units)
            if (unit.ranges.any { it.plugin!=null }) unit.kotlin?.let(::edited)
    }

    @Synchronized fun edited(path:String) {
        if (!hasSource(path)) return
        owner?.let { references.declarationPending(it,path) }
        revision++
        pending.add(path)
        wake.trySend(Unit)
    }

    @Synchronized fun retry() {
        if (owner==null || modules.isEmpty()) {
            if (!project.isDisposed && TrustedProjects.isProjectTrusted(project))
                project.appRoot()?.let { project.getService(ProjectSync::class.java).start(it) }
            return
        }
        pending.addAll(modules.values.flatMap { it.baseline.sources.keys })
        revision++
        wake.trySend(Unit)
    }

    private fun isCurrent(work:Work) = !project.isDisposed && owner===work.child && revision==work.revision

    @Synchronized private fun failed(work: Work, message: String) {
        if (!isCurrent(work)) return
        references.declarationFailed(work.child,message)
        report(message)
    }

    private fun report(message:String?) {
        if (failure==message) return
        failure = message
        notifyEditors()
    }

    private fun notifyEditors() {
        if (!project.isDisposed) com.intellij.ui.EditorNotifications.getInstance(project).updateAllNotifications()
    }

    fun unavailable(child:Process, message:String) {
        if (owner===child) report(message)
    }

    @Synchronized fun disconnected(child:Process) {
        if (owner!==child) return
        reset(participants=tracked)
        report("The kjs declaration service stopped. Sync the project.")
    }

    suspend fun attach(child:Process, model:IdeaModel, event:JsonObject, consumers:Set<String>) {
        if (owner!==child) return
        val layout = event.getAsJsonArray("layout") ?: return unavailable(child,
            "The project CLI does not provide declaration snapshots. Install a matching version of kjs.")
        val root = File(model.root.path,".kjs-idea")
        val inputs = model.kotlinFiles.map { it.path }.toSet()
        val units = layout.mapNotNull { value ->
            val data = value.asJsonObject
            val path = File(data["file"].asString)
            require(path.canonicalFile==path && path.toPath().startsWith(root.toPath()) && path.name.endsWith(".d.mts"))
            val source = data["kotlin"]?.takeUnless { it.isJsonNull }?.asString
            if (source!=null && source !in inputs) return@mapNotNull null
            val raw = path.readText().replace("\r\n","\n")
            val hash = java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(raw.toByteArray()))
            require(hash==data["digest"].asString) { "Changed JS declaration: " + path.name }
            LocalFileSystem.getInstance().refreshAndFindFileByIoFile(path)
            if (source!=null) {
                val mirror = File(source).relativeTo(File(model.root.path)).invariantSeparatorsPath
                    .removeSuffix(".kt")+".d.kt.ts"
                LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(File(event["path"].asString).parentFile,"kt/$mirror"))
            }
            LiveUnit(path.path,source,raw,data.getAsJsonArray("ranges").map {
                val range = it.asJsonObject
                LiveRange(LiveKey(range["kind"].asString,range["name"].asString),range["start"].asInt,range["end"].asInt,range["plugin"]?.asString)
            })
        }
        if (units.isEmpty()) return
        val saved = inputs.associateWith { File(it).readText().replace("\r\n","\n").replace('\r','\n') }
        val projectionAnnotations = event.getAsJsonArray("projectionAnnotations")
            ?.mapTo(mutableSetOf()) { it.asString }.orEmpty()
        val baseline = readAction {
            val psi = KtPsiFactory(project,false)
            LiveAnalysis(saved.mapValues { (path,text) -> psi.createFile(File(path).name,text).liveSource(projectionAnnotations) })
        }
        val module = LiveModule(model.name,baseline,units,consumers,projectionAnnotations)
        delivery.withLock {
            if (owner!==child) return
            changeOwner()
            val savedViews = units.filter { it.path in released }
            if (savedViews.isNotEmpty()) {
                // Refreshing the VFS alone does not acknowledge the restored
                // files in a running TypeScript service. Publish them before
                // the module becomes visible, even with no unsaved Kotlin.
                val restored = withContext(Dispatchers.EDT) {
                    if (project.isDisposed || owner!==child || !TrustedProjects.isProjectTrusted(project)) return@withContext emptyList()
                    savedViews.map { unit -> LiveView.open(unit, reloadFor = project).also { views[unit.path] = it } }
                }
                if (owner!==child || restored.isEmpty()) return
                if (needsDelivery(child,consumers)) host?.update(restored,consumers)
                else restored.forEach { it.pending = true }
                released = released - savedViews.map { it.path }.toSet()
            }
        }
        val dirty = readAction {
            val manager = FileDocumentManager.getInstance()
            manager.unsavedDocuments.mapNotNull { manager.getFile(it)?.path }.filter { it in inputs }
        }
        synchronized(this) {
            if (owner!==child) return
            modules[model.name] = module
            if (model.name in projected) for (path in inputs) edited(path)
            for (path in dirty) edited(path)
        }
    }

    // Do not block KMR or start a language server for a closed document.
    // fileOpened also runs on the EDT, so no open can be missed between
    // testing the consumers and registering this deferred update.
    private suspend fun needsDelivery(child: Process, consumers: Set<String>) = withContext(Dispatchers.EDT) {
        if (owner!==child || project.isDisposed) return@withContext false
        val open = FileEditorManager.getInstance(project).openFiles.any { it.path in consumers }
        waitingForEditor = if (open) waitingForEditor - consumers else waitingForEditor + consumers
        open
    }

    private suspend fun refresh(work:Work) {
        if (!isCurrent(work) || !TrustedProjects.isProjectTrusted(project)) return
        val editingTemplate = withContext(Dispatchers.EDT) {
            if (!isCurrent(work)) return@withContext false
            val pm = PsiDocumentManager.getInstance(project)
            for (path in work.dirty) {
                val file = LocalFileSystem.getInstance().findFileByPath(path) ?: continue
                val doc = FileDocumentManager.getInstance().getCachedDocument(file) ?: continue
                // Keep the previous symbol and its usages until an in-place
                // refactoring commits or rolls back its provisional text.
                if (EditorFactory.getInstance().getEditors(doc,project).any {
                        InplaceRefactoring.getActiveInplaceRenamer(it)!=null
                    }) return@withContext true
                if (!pm.isCommitted(doc)) pm.commitDocument(doc)
            }
            false
        }
        if (editingTemplate) {
            delay(100)
            if (isCurrent(work)) wake.trySend(Unit)
            return
        }
        if (!isCurrent(work)) return
        val results = smartReadAction(project) {
            work.modules.associateWith { module ->
                val dirty = work.dirty.intersect(module.baseline.sources.keys)
                if (dirty.isEmpty()) module.current else module.refresh(project,dirty)
            }
        }
        if (!isCurrent(work)) return
        val drafts = results.flatMap { (module,result) ->
            module.declarations(result,work.projected[module.name]).entries
        }.associate { it.toPair() }
        val touched = mutableListOf<LiveView>()
        withContext(Dispatchers.EDT) {
            if (!isCurrent(work) || !TrustedProjects.isProjectTrusted(project)) return@withContext
            for (module in work.modules) for (unit in module.units) {
                val next = drafts[unit.path] ?: unit.original
                if (next==unit.original && unit.path !in views) continue
                val view = views.getOrPut(unit.path) { LiveView.open(unit) }
                view.replace(project,next)
                if (view.pending) touched.add(view)
            }
        }
        if (!isCurrent(work)) return
        val changed = touched.mapTo(hashSetOf()) { it.file.path }
        val consumers = work.modules.filter { module -> module.units.any { it.path in changed } }
            .flatMapTo(linkedSetOf()) { it.consumers }
        if (touched.isNotEmpty() && needsDelivery(work.child,consumers)) {
            if (!isCurrent(work)) return
            val service = host ?: throw PendingExport("Enable the JavaScript plugin for live TypeScript declarations")
            service.update(touched,consumers)
            // If an edit arrived while TS was acknowledging the previous
            // request, keep the views pending for the latest generation.
            synchronized(this) {
                if (!isCurrent(work)) return
                for (view in touched) view.pending = false
                published++
            }
            // Undo is another version of the same TS document. Keep the
            // protocol handle until this model is retired, avoiding a close
            // racing the next geterr or a rapid redo.
            if (!isCurrent(work)) return
            restartEditors(consumers,work.child)
        }
        synchronized(this) {
            if (!isCurrent(work)) return
            lastAnalyzed = results.filter { it.key.current !== it.value }.values.flatMapTo(linkedSetOf()) { it.analyzed }
            lastExports = results.filter { it.key.current !== it.value }.values.sumOf { it.exports }
            for ((module,analysis) in results) module.commit(analysis,work.dirty)
            viewsActive = drafts.isNotEmpty()
            references.changedDeclarations(work.child,drafts)
            pending.removeAll(work.dirty)
            report(results.values.firstNotNullOfOrNull { it.incomplete.values.firstOrNull()?.values?.firstOrNull() })
            completed = work.revision
        }
    }

    private suspend fun restartEditors(consumers:Set<String>,child:Process) = withContext(Dispatchers.EDT) {
        if (owner!==child || project.isDisposed) return@withContext
        val analyzer = DaemonCodeAnalyzer.getInstance(project)
        for (file in FileEditorManager.getInstance(project).openFiles) if (file.path in consumers)
            PsiManager.getInstance(project).findFile(file)?.let { analyzer.restart(it,this@LiveDeclarations) }
    }

    private suspend fun changeOwner() {
        val next = owner
        if (next === active) return
        if (views.isNotEmpty()) released = views.keys.toSet()
        try { retire() }
        catch (e:CancellationException) { throw e }
        catch (e:Exception) { log.warn("Cannot release old declaration views",e) }
        active = next
    }

    private suspend fun retire() {
        if (views.isEmpty()) return
        val previous = views.values.toList()
        views.clear()
        withContext(Dispatchers.EDT) {
            if (!project.isDisposed) for (view in previous) {
                if (view.file.isValid && view.document.text==view.text &&
                    !FileDocumentManager.getInstance().isDocumentUnsaved(view.document))
                    view.replace(project,view.original)
            }
        }
        if (!project.isDisposed) host?.release(previous)
    }
}
