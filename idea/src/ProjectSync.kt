@file:OptIn(org.jetbrains.kotlin.analysis.api.KaImplementationDetail::class, org.jetbrains.kotlin.analysis.api.KaPlatformInterface::class)

package dev.kjs.query

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.ide.trustedProjects.TrustedProjectsListener
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.notification.Notification
import com.intellij.notification.NotificationAction
import com.intellij.openapi.ide.CopyPasteManager
import java.awt.datatransfer.StringSelection
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.*
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.readAction
import com.intellij.openapi.application.writeAction
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.fileEditor.FileEditorOpenRequest
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.wm.WindowManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity
import com.intellij.openapi.util.text.StringUtil
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.openapi.vfs.VirtualFileManager
import com.intellij.openapi.vfs.newvfs.BulkFileListener
import com.intellij.openapi.vfs.newvfs.events.VFileEvent
import dev.kjs.dev.contract
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.jetbrains.kotlin.analysis.api.platform.modification.KotlinGlobalSourceOutOfBlockModificationEvent
import org.jetbrains.kotlin.analysis.api.platform.modification.KotlinModificationEvent
import org.jetbrains.kotlin.analysis.low.level.api.fir.sessions.LLFirSession
import org.jetbrains.kotlin.analysis.low.level.api.fir.sessions.LLFirSessionConfigurator
import org.jetbrains.kotlin.platform.js.JsPlatforms
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.psi.KtPsiFactory
import java.io.File
import com.intellij.openapi.module.ModuleManager
import org.jetbrains.kotlin.analysis.api.projectStructure.KaSourceModule
import com.intellij.ide.util.PropertiesComponent
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

// Binary LL FIR sessions do not run the source module's plugin registrar.
@OptIn(org.jetbrains.kotlin.analysis.low.level.api.fir.LLFirInternals::class)
class ProjectLibraryViews: LLFirSessionConfigurator {
    override fun configure(session: LLFirSession) {
        if (session.kind == FirSession.Kind.Library && session.ktModule.targetPlatform == JsPlatforms.defaultJsPlatform &&
            session.project.getServiceIfCreated(ProjectSync::class.java)!=null) session.installPropertyViews()
    }
}

class ProjectRegistrar : QueryRegistrar() {
    private fun importer(session: FirSession): ProjectSync? {
        val source = session as? LLFirSession ?: return null
        val project = source.project
        if (project.isDisposed) return null
        val sync = project.getServiceIfCreated(ProjectSync::class.java) ?: return null
        return sync.takeIf { source.ktModule.targetPlatform == JsPlatforms.defaultJsPlatform }
    }

    internal override fun enabled(session:FirSession) = importer(session)!=null
    internal override fun client(session: FirSession): Inference? =
        importer(session)?.clientFor(((session as LLFirSession).ktModule as? KaSourceModule)?.name)
}

internal fun Project.appRoot(): File? = basePath?.let(::File)?.takeIf { File(it, "package.json").isFile }

class PackageActivity : ProjectActivity {
    override suspend fun execute(project: Project) {
        val root = project.appRoot() ?: return
        withContext(Dispatchers.IO) {
            if (runCatching { isProject(root) }.getOrNull() == true) {
                project.service<ProjectSync>().start(root)
            }
        }
    }
}

private fun isProject(root: File) = File(root, "kotlin.json").isFile ||
    manifest(root).getAsJsonObject("kjs")?.let { !it.has("format") && (!it.has("platforms") || it.has("module")) } == true

private val configFiles = setOf("kotlin.json", "package.json", "package-lock.json", "tsconfig.json", "npm-shrinkwrap.json",
    "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb", "deno.lock", "deno.json", "deno.jsonc")
private val sourceKinds = setOf("kt", "ts", "js", "mts", "mjs", "tsx", "jsx", "cts", "cjs", "vue")
private val ignored = setOf(".idea", ".git", ".kjs", ".kjs-idea", "dist", "node_modules")
private const val ENV_KEY = "kjs.selectedEnvironment"

class EnvironmentAction : AnAction() {
    override fun getActionUpdateThread() = ActionUpdateThread.BGT
    override fun update(e:AnActionEvent) {
        val sync=e.project?.getServiceIfCreated(ProjectSync::class.java)
        e.presentation.isEnabledAndVisible = (sync?.variants?.size ?: 0)>1
        sync?.selectedEnvironment?.let { e.presentation.text = "Select kjs Environment ($it)" }
    }
    override fun actionPerformed(e: AnActionEvent) {
        e.project?.let(::chooseEnvironment)
    }
}

class SyncAction : AnAction() {
    override fun getActionUpdateThread() = ActionUpdateThread.BGT
    override fun update(e:AnActionEvent) {
        e.presentation.isEnabledAndVisible=e.project?.getServiceIfCreated(ProjectSync::class.java)!=null
    }
    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        if (!TrustedProjects.isProjectTrusted(project)) return
        project.appRoot()?.let { project.service<ProjectSync>().start(it) }
    }
}

@Service(Service.Level.PROJECT)
internal class ProjectSync(private val project: Project, private val scope: CoroutineScope) : Disposable {
    val references = SourceReferences(project,scope)
    val projections = EditorProjections(project,scope)
    val embedded = EmbeddedDocuments(project,scope)
    val live = LiveDeclarations(project,scope,references)
    private val lock = Mutex()
    private val log = logger<ProjectSync>()
    @Volatile var client: Inference? = null
        private set
    @Volatile var imported: IdeaModel? = null
        private set
    @Volatile var environments: List<String> = emptyList()
        private set
    @Volatile var variants: List<String> = emptyList()
        private set
    @Volatile var selectedEnvironment: String? = null
        private set
    @Volatile private var requestedEnvironment: String? = null
    @Volatile private var selectionRevision = 0L

    @Synchronized
    fun selectEnvironment(name:String) {
        val root=project.appRoot() ?: return
        if (!TrustedProjects.isProjectTrusted(project) || name !in variants) return
        if (name==(requestedEnvironment ?: selectedEnvironment) && failure==null) return
        requestedEnvironment=name
        selectionRevision++
        editorRefresh?.cancel()
        schedule(root,0)
    }
    @Volatile private var models: List<IdeaModel> = emptyList()
    fun hasProjections(path:String)=clients.values.any { it!=null } && models.any { model->model.kotlinFiles.any { it.path==path } }
    @Volatile private var clients: Map<String, Inference?> = emptyMap()
    @Volatile private var hints = emptyMap<String,Map<String,List<CallHint>>>()
    fun hintsFor(module:String?):Map<String,List<CallHint>> {
        val index=hints
        return index.values.singleOrNull() ?: index[module].orEmpty()
    }
    @Volatile private var npmIndex = emptyMap<String,List<NpmModule>>()
    fun npmFor(module:String?):List<NpmModule> {
        val index=npmIndex
        return index.values.singleOrNull() ?: index[module].orEmpty()
    }
    fun clientFor(module: String?): Inference? {
        val map = clients
        if (map.size <= 1) return client
        return map[module?.removeSurrounding("<", ">")]
    }
    val compatibility=CompatibilityNotices(project)
    @Volatile private var dependencyNotice: Notification? = null
    val notice:Notification? get() = dependencyNotice ?: compatibility.notification
    private fun showNotice(root:File, message:String?, command:String?=null) {
        dependencyNotice?.expire()
        dependencyNotice=null
        if (message==null || project.isDisposed) return
        val item=NotificationGroupManager.getInstance().getNotificationGroup("kjs").createNotification(
            if (command!=null) "kjs dependency setup" else "kjs sync failed",
            StringUtil.escapeXmlEntities(message.take(1024)),NotificationType.ERROR)
        if (command!=null) item.addAction(NotificationAction.createSimple("Copy command") {
            CopyPasteManager.getInstance().setContents(StringSelection(command))
        })
        item.addAction(NotificationAction.createSimple("Sync kjs Project") {
            if (!project.isDisposed && TrustedProjects.isProjectTrusted(project)) schedule(root,0)
        })
        dependencyNotice=item
        item.notify(project)
    }
    private class ImportFailure(message:String,val command:String?):IllegalStateException(message)
    @Volatile var failure: String? = null
        private set
    @Volatile var declarations: String? = null
        private set
    @Volatile var skippedSyncs: Int = 0
        private set
    @Volatile private var process: Process? = null
    @Volatile private var cliInputs = emptySet<File>()
    private var listening = false
    private var delayed: Job? = null
    private var editorRefresh: Job? = null
    val syncing: Boolean
        @Synchronized get() = lock.isLocked || delayed?.isActive==true || editorRefresh?.isActive==true
    private var editorImports: Map<String,String> = emptyMap()
    @Volatile private var bindingInputs = emptySet<String>()
    private var lastInputs: ByteArray? = null

    @Synchronized
    fun start(root: File) {
        if (!listening) {
            listening = true
            val bus = ApplicationManager.getApplication().messageBus.connect(this)
            project.messageBus.connect(this).subscribe(FileEditorManagerListener.Before.FILE_EDITOR_MANAGER,
                object : FileEditorManagerListener.Before {
                    override fun beforeFileOpened(source:FileEditorManager,file:com.intellij.openapi.vfs.VirtualFile) {
                        live.opening(file.path)
                    }
                })
            project.messageBus.connect(this).subscribe(FileEditorManagerListener.FILE_EDITOR_MANAGER,
                object : FileEditorManagerListener {
                    override fun fileOpened(source:FileEditorManager,file:com.intellij.openapi.vfs.VirtualFile) {
                        live.opened(file.path)
                    }
                })
            EditorFactory.getInstance().eventMulticaster.addDocumentListener(object : DocumentListener {
                override fun beforeDocumentChange(event: DocumentEvent) {
                    val file = FileDocumentManager.getInstance().getFile(event.document) ?: return
                    embedded.beforeEdit(file.path,event)
                }
                override fun documentChanged(event: DocumentEvent) {
                    val file = FileDocumentManager.getInstance().getFile(event.document) ?: return
                    references.edited(file.path)
                    projections.edited(file.path)
                    if (embedded.edited(file.path,event.document)) return
                    if (file.path in bindingInputs) {
                        schedule(root,650,editorOnly=true)
                        return
                    }
                    if (file.extension != "kt" || models.none { model -> model.kotlinFiles.any { it.path == file.path } }) return
                    live.edited(file.path)
                    schedule(root, 650, editorOnly = true)
                }
            }, this)
            bus.subscribe(TrustedProjectsListener.TOPIC, object : TrustedProjectsListener {
                override fun onProjectTrusted(project: Project) {
                    if (project === this@ProjectSync.project) schedule(root, 0)
                }
                override fun onProjectUntrusted(project: Project) {
                    if (project === this@ProjectSync.project) disconnect()
                }
            })
            bus.subscribe(VirtualFileManager.VFS_CHANGES, object : BulkFileListener {
                override fun after(events: List<VFileEvent>) {
                    if (events.any {
                        if (isOutput(it.path)) return@any false
                        val relative = it.path.removePrefix(root.path + "/")
                        relative in configFiles ||
                            cliInputs.any { input -> input.path == it.path || input.parent == it.path } || (it.path.startsWith(root.path + "/") &&
                            (relative.substringAfterLast('.') in sourceKinds || relative.substringAfterLast('.') in embedded.extensions || failure != null && relative.endsWith(".json")) && relative.split('/').none { dir -> dir in ignored }) ||
                            models.any { m -> (m.npmFiles + m.inputs).any { f -> f.path == it.path } }
                    }) schedule(root, 750)
                }
            })
        }
        if (TrustedProjects.isProjectTrusted(project)) schedule(root, 0)
    }

    // Request only new imports. For the current model, aliases and removals
    // already resolve against K2's live document. A save replaces the model
    // with the exact on-disk set. No editor contents go to the Vite process.
    private suspend fun additions(): Map<String,String> {
        val inputs = bindingInputs.filterNotTo(mutableSetOf(),embedded::owns)
        val files = (models.flatMap { it.kotlinFiles } + inputs.map(::File)).associateBy { it.path }
        val buffers = readAction {
            val manager = FileDocumentManager.getInstance()
            manager.unsavedDocuments.mapNotNull { doc ->
                val file = files[manager.getFile(doc)?.path] ?: return@mapNotNull null
                file to doc.immutableCharSequence.toString()
            }
        }
        val result = embedded.additions().toMutableMap()
        for ((file,text) in buffers) {
            if (!file.isFile || file.path !in inputs && "import" !in text) continue
            val saved = file.readText().replace("\r\n","\n")
            if (file.path in inputs) {
                if (text!=saved) result[file.path]=text
                continue
            }
            val extra = readAction {
                val factory = KtPsiFactory(project,false)
                fun imports(source: String) = factory.createFile(source).importDirectives.mapNotNull { directive ->
                    val target = directive.importedFqName ?: return@mapNotNull null
                    if (target.asString().substringBefore('.') !in setOf("local","npm","node") &&
                        directive.importedReference?.text?.startsWith("`") != true) return@mapNotNull null
                    directive.importedReference?.text?.let { "import " + it + if (directive.isAllUnder) ".*" else "" }
                }.toSet()
                imports(text) - imports(saved)
            }
            if (extra.isNotEmpty()) result[file.path] = extra.sorted().joinToString("\n")
        }
        return result
    }

    @Synchronized
    private fun schedule(root: File, delayMs: Long, editorOnly: Boolean = false) {
        if (editorOnly) editorRefresh?.cancel() else delayed?.cancel()
        val revision=selectionRevision
        val refresh = scope.launch(Dispatchers.IO) {
            delay(delayMs)
            lock.withLock {
                try {
                    if (revision!=selectionRevision || !TrustedProjects.isProjectTrusted(project)) return@withLock
                    if (!File(root, "package.json").isFile || !isProject(root)) {
                        disconnect()
                        return@withLock
                    }
                    val extra = additions()
                    if (editorOnly && extra == editorImports) return@withLock
                    if (requestedEnvironment==null && !editorOnly && delayMs > 0 && extra == editorImports && process?.isAlive == true && failure == null && inputs(root).contentEquals(lastInputs)) {
                        skippedSyncs++
                        return@withLock
                    }
                    // Node publishes .kjs-idea before it emits reverse types. Cancelling
                    // it after publication would strand the previous worker on a stale
                    // generation. Only coalesce requests still waiting to start.
                    val job=coroutineContext.job
                    synchronized(this@ProjectSync) {
                        if (editorOnly) {
                            if (editorRefresh!==job) return@withLock
                            editorRefresh=null
                        } else {
                            if (delayed!==job) return@withLock
                            delayed=null
                        }
                    }
                    failure = null
                    sync(root, extra, revision)
                    editorImports = extra
                    if (!editorOnly) {
                        val snapshot=inputs(root)
                        // Do not mark changes arriving during this import as handled.
                        synchronized(this@ProjectSync) { lastInputs=if (delayed==null) snapshot else null }
                    }
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    if (revision!=selectionRevision) return@withLock
                    requestedEnvironment=null
                    failure = e.message ?: e.toString()
                    log.warn("kjs import failed", e)
                    if (e is IncompatibleProject) {
                        showNotice(root,null)
                        compatibility.update(e.report) { schedule(root,0) }
                        withContext(Dispatchers.EDT) { updateEnvironmentWidget(project) }
                    } else {
                        if (imported==null) compatibility.update(null)
                        showNotice(root,failure,(e as? ImportFailure)?.command)
                    }
                }
            }
        }
        if (editorOnly) editorRefresh = refresh else delayed = refresh
    }

    // Use exactly the CLI's PSI rule for edits that leave generated declarations
    // unchanged. An adapter can identify the body of a rendering lambda.
    private fun isOutput(path: String) = models.any { model ->
        model.outputDir?.let { path == it.path || path.startsWith(it.path + "/") } == true
    }

    private suspend fun inputs(root: File): ByteArray {
        val hash = MessageDigest.getInstance("SHA-256")
        for (file in (models.flatMap { it.npmFiles + it.inputs } + cliInputs).distinct()) {
            // An editor can replace a declaration or lock file and retain
            // both its mtime and its size. Observe the VFS revision too.
            val version = LocalFileSystem.getInstance().findFileByIoFile(file)?.modificationStamp
            hash.update("${file.path}:${file.length()}:${file.lastModified()}:$version".toByteArray())
            hash.update(0)
        }
        val files = configFiles.map { root.resolve(it) }.filter { it.isFile } + root.walkTopDown()
            .onEnter { it.name !in ignored && !isOutput(it.path) && !java.nio.file.Files.isSymbolicLink(it.toPath()) }
            .filter { it.isFile && (it.extension in sourceKinds || it.extension in embedded.extensions) }.sorted().toList()
        for (file in files) {
            val model = models.find { file in it.kotlinFiles }
            hash.update(file.path.toByteArray())
            hash.update(0)
            if (file.extension == "kt" && model?.bodyFactory != null) {
                val source = file.readText().replace("\r\n", "\n").replace('\r', '\n')
                val parts = readAction { KtPsiFactory(project, false).contract(source, model.bodyProperty, model.bodyFactory) }
                parts.forEach { hash.update(it.toByteArray()); hash.update(0) }
            } else hash.update(file.readBytes())
            hash.update(0)
        }
        return hash.digest()
    }

    private suspend fun sync(root: File, extra: Map<String,String>, revision:Long) {
        check(TrustedProjects.isProjectTrusted(project)) { "Trust this project before synchronizing" }
        val pkg = manifest(root)
        if (!isProject(root)) return
        val runtime = try {
            val candidates=cliCandidates(root,pkg)
            cliInputs=candidates.flatMapTo(linkedSetOf()) { dir ->
                listOf(dir.resolve("package.json"),dir.resolve(LANGUAGE_FILE))
            }
            resolveRuntime(candidates,IdeaHost.installed(project),project::kjsNode,imported?.runtime)
        } catch (e:Exception) {
            if (e !is CancellationException && imported!=null) disconnect()
            throw e
        }
        cliInputs=cliInputs + File(runtime.home,"package.json") + runtime.bridge + runtime.home.resolve(LANGUAGE_FILE)
        if (imported?.runtime?.let { it.version!=runtime.version || it.home!=runtime.home || it.language!==runtime.language ||
            it.compatibility!=runtime.compatibility }==true) disconnect()
        check(TrustedProjects.isProjectTrusted(project)) { "Trust this project before synchronizing" }
        val builder = ProcessBuilder(runtime.node, runtime.bridge.absolutePath).directory(root).redirectErrorStream(true).apply {
            // Opening a project never authorizes downloading an absent runtime.
            environment()["KJS_OFFLINE"] = "1"
            if (runtime.language!=null) environment()["KJS_IDEA_LANGUAGE"] = LANGUAGE_ABI.toString()
            else environment().remove("KJS_IDEA_LANGUAGE")
            if (runtime.protocol==CURRENT_PROTOCOL) {
                environment()["KJS_IDEA_CAPABILITIES"] = com.google.gson.Gson().toJson(runtime.compatibility.host.features)
            } else environment().remove("KJS_IDEA_CAPABILITIES")
            environment()["KJS_IDEA_NAVIGATION"] = "1"
            environment()["KJS_IDEA_REFERENCES"] = "1"
            environment()["KJS_EDITOR_JAVA"] = File(System.getProperty("java.home"),"bin/java").absolutePath
            environment()["KJS_EDITOR_BRIDGE"] = listOf(EditorBridge::class.java,JsonObject::class.java)
                .joinToString(File.pathSeparator) { com.intellij.util.PathUtil.getJarPathForClass(it) }
            environment().remove("KJS_IDEA_IMPORTS")
            if (extra.isNotEmpty()) environment()["KJS_IDEA_IMPORTS"] = "1"
            (requestedEnvironment ?: PropertiesComponent.getInstance(project).getValue(ENV_KEY))
                ?.let { environment()["KJS_IDEA_ENV"] = it }
            environment().remove("KJS_SOCKET")
        }
        val child = try { builder.start() } catch (error: java.io.IOException) {
            throw IllegalStateException("Cannot start Node.js. Install Node.js 22.14+ or set KJS_NODE, then use Tools → Sync kjs Project.", error)
        }
        val reader = child.inputStream.bufferedReader()
        try {
            if (extra.isNotEmpty()) {
                val payload = JsonObject().apply { extra.forEach { (path,text) -> addProperty(path,text) } }
                child.outputStream.write((payload.toString()+"\n").toByteArray())
                child.outputStream.flush()
            }
            val tail = ArrayDeque<String>()
            suspend fun next(): JsonObject? {
                while (true) {
                    val line = runInterruptible { reader.readLine() } ?: return null
                    if (line.startsWith("KJS_IDEA ")) return JsonParser.parseString(line.substringAfter(' ')).asJsonObject
                    if (tail.size >= 12) tail.removeFirst()
                    tail.addLast(line.take(512))
                }
            }
            val data = next() ?: error("Node exited without a project model. " + tail.joinToString("\n"))
            if (data["event"].asString != "model")
                throw ImportFailure(data["message"].asString,data.getAsJsonObject("advice")?.get("command")?.asString)
            val activeRuntime = try { runtime.verify(data) } catch (e:IllegalStateException) {
                disconnect()
                throw e
            }
            val fs = LocalFileSystem.getInstance()
            val base = checkNotNull(fs.refreshAndFindFileByIoFile(root))
            // The Node bridge replaces the entire model tree. Refresh removed
            // variants too, or switching back can reuse an unindexed VFS entry.
            val generated=checkNotNull(fs.refreshAndFindFileByIoFile(root.resolve(".kjs-idea")))
            VfsUtil.markDirtyAndRefresh(false,true,true,generated)
            val records = data.getAsJsonArray("models")?.map { it.asJsonObject } ?: listOf(data)
            // npm files can live outside the module's source roots. Populate
            // VFS before entering a read action in Go to Declaration.
            records.flatMap { it.getAsJsonArray("bridges")?.toList().orEmpty() }
                .flatMap { it.asJsonObject.getAsJsonArray("targets")?.toList().orEmpty() }
                .flatMap { listOfNotNull(it.asJsonObject["file"]?.asString,
                    it.asJsonObject.getAsJsonObject("source")?.get("file")?.asString) }
                .distinct().forEach { fs.refreshAndFindFileByIoFile(File(it)) }
            val advice=records.flatMap { it.getAsJsonArray("advice")?.toList().orEmpty() }.map { it.asJsonObject }
            showNotice(root,advice.takeIf { it.isNotEmpty() }?.joinToString("\n") { it["message"].asString },
                advice.firstOrNull()?.get("command")?.asString)
            val nextModels = records.map { item ->
                fun files(key: String) = item.getAsJsonArray(key)?.map { File(it.asString) }.orEmpty()
                val src = files("roots").ifEmpty { listOf(File(item["source"].asString)) }
                val folders = (src.filter { it.isDirectory } + File(item["generated"].asString)).distinct().map {
                    checkNotNull(fs.refreshAndFindFileByIoFile(it)) { "Missing source root $it" }
                }
                val libraries = files("libraries").onEach { file ->
                    check(file.extension == "klib" && fs.refreshAndFindFileByIoFile(file) != null) { "Missing Kotlin/JS library $file" }
                }
                val hmr = item.getAsJsonObject("hmr")
                val options = item.getAsJsonObject("options")?.entrySet()?.filter { it.value.isJsonPrimitive }
                    ?.associate { it.key to it.value.asString }.orEmpty()
                IdeaModel(base, activeRuntime, item["module"].asString, folders, libraries,
                    files("processors"), files("compilerPlugins"), files("packages"),
                    hmr?.get("bodyProperty")?.asString, hmr?.get("bodyFactory")?.asString,
                    files("watch"), files("files"), options, item.getAsJsonArray("friends")?.map { it.asString }.orEmpty(),
                    item.getAsJsonArray("modules")?.map { it.asString }.orEmpty(), files("excluded"),
                    item.get("outputDir")?.let { File(it.asString) })
            }
            val packages=nextModels.map { item->
                val sources=item.kotlinFiles.mapNotNull { fs.refreshAndFindFileByIoFile(it) }
                readAction {
                    val manager=com.intellij.psi.PsiManager.getInstance(project)
                    sources.mapNotNull { (manager.findFile(it) as? org.jetbrains.kotlin.psi.KtFile)?.packageFqName?.asString() }.toSet()
                }
            }
            val tips=records.map(::readHints)
            val exports=records.map { record ->
                record.getAsJsonArray("npmValues")?.map { item ->
                    val value=item.asJsonObject
                    NpmModule(value["path"].asString,value["id"].asString,value.getAsJsonArray("names").map { it.asString })
                }.orEmpty()
            }
            // Initialize language state from the actual project snapshot on
            // the import worker, before publishing anything to K2 or the EDT.
            val prepared = try {
                records.mapIndexed { index,record ->
                    record["socket"]?.let {
                        Inference(it.asString, packages=packages[index],
                            language=activeRuntime.language?.runtime ?: ProjectLanguage(),
                            editorNames=record.getAsJsonObject("typeNames")?.entrySet()?.associate { e->e.key to e.value.asString }.orEmpty(),
                            checkCancelled = { com.intellij.openapi.progress.ProgressManager.checkCanceled() }
                        ).also { client ->
                            val module = nextModels[index].name
                            client.liveKeys = { references.liveKeys(module) }
                            client.projection.operations()
                        }
                    }
                }
            } catch (e: LinkageError) {
                disconnect()
                throw IllegalStateException("Cannot link kjs ${activeRuntime.version} language engine: ${e.message}",e)
            }
            val model = nextModels.first()
            val old = process
            withContext(Dispatchers.EDT) {
                writeAction {
                    if (revision!=selectionRevision) throw CancellationException("Superseded kjs environment")
                    check(!project.isDisposed && TrustedProjects.isProjectTrusted(project))
                    val mappings = mutableMapOf<String, Inference?>()
                    val installed = mutableMapOf<String, com.intellij.openapi.module.Module>()
                    val manager=ModuleManager.getInstance(project)
                    val secondary=nextModels.drop(1).map { it.name }.toSet()
                    for (module in manager.modules) {
                        val owner=module.getOptionValue(OWNED_MODULE) ?: continue
                        if (module.name=="kjs.$owner" && owner !in secondary) manager.disposeModule(module)
                    }
                    for ((index, current) in nextModels.withIndex()) {
                        val previous = if (index == 0) imported else models.find { it.name == current.name }
                        val module = current.install(project, index == 0, previous)
                        installed[current.name] = module
                        mappings[module.name] = prepared[index]
                    }
                    for ((index,current) in nextModels.withIndex()) {
                        current.link(installed.getValue(current.name), installed,
                            if (index==0) imported else models.find { it.name == current.name })
                    }
                    environments = data.getAsJsonArray("environments")?.map { it.asString } ?: listOf(model.name)
                    hints = mappings.keys.zip(tips).toMap()
                    npmIndex = mappings.keys.zip(exports).toMap()
                    clients = mappings
                    models = nextModels
                    bindingInputs = records.flatMap { r -> r.getAsJsonArray("bindingInputs")?.map { it.asString }.orEmpty() }.toSet()
                    val enabled=activeRuntime.compatibility.enabled
                    references.install(child,records,RENAME_FEATURE in enabled)
                    projections.install(child,records)
                    if (EMBEDDED_FEATURE in enabled) embedded.install(child,records) else embedded.clear()
                    if (LIVE_FEATURE !in enabled) live.reset()
                    else live.reset(child,records.filter { it["reverse"]?.asBoolean==true }.flatMapTo(linkedSetOf()) { r ->
                        listOf("files","consumers").flatMap { key -> r.getAsJsonArray(key).map { it.asString } }
                    })
                    process = child
                    client = mappings.values.first()
                    project.messageBus.syncPublisher(KotlinModificationEvent.TOPIC)
                        .onModification(KotlinGlobalSourceOutOfBlockModificationEvent)
                    declarations = null
                    imported = model
                    variants = data.getAsJsonArray("variants")?.map { it.asString } ?: emptyList()
                    selectedEnvironment = data["selected"]?.asString?.takeIf { it in variants }
                    PropertiesComponent.getInstance(project).setValue(ENV_KEY,selectedEnvironment)
                    requestedEnvironment=null
                }
                compatibility.update(activeRuntime.compatibility)
                DaemonCodeAnalyzer.getInstance(project).restart(this@ProjectSync)
                updateEnvironmentWidget(project)
            }
            old?.let { stop(it) }
            log.info("kjs ${activeRuntime.version} from ${activeRuntime.home} via ${activeRuntime.node} imported ${nextModels.map { it.name }}, ${nextModels.sumOf { it.libraries.size }} Kotlin/JS libraries")
            scope.launch(Dispatchers.IO) {
                try {
                    while (isActive) {
                        val event = next() ?: break
                        if (process !== child) break
                        when (event["event"].asString) {
                            "referencesReady" -> references.start(child)
                            "references" -> references.accept(child,event)
                            "editor" -> projections.accept(child,event)
                            "embedded" -> embedded.accept(child,event) { schedule(root,180,editorOnly=true) }
                            "navigate" -> {
                                try { navigate(child,event) }
                                catch (e: CancellationException) { throw e }
                                catch (e: Exception) { log.warn("Cannot open kjs diagnostic", e) }
                            }
                            "types" -> {
                                val path = event["path"].asString
                                fs.refreshAndFindFileByPath(path)
                                val environment = event["module"].asString
                                val index = nextModels.indexOfFirst { it.name==environment }
                                if (index>=0) try {
                                    val consumers = records[index].getAsJsonArray("consumers").map { it.asString }.toSet()
                                    live.attach(child,nextModels[index],event,consumers)
                                } catch (e: CancellationException) {
                                    throw e
                                } catch (e: Exception) {
                                    live.unavailable(child,"Cannot load TypeScript declaration snapshots. Sync the project.")
                                    log.warn("kjs declarations unavailable",e)
                                }
                                if (process !== child) break
                                declarations = path
                            }
                            "diagnostic" -> {
                                live.unavailable(child,"Kotlin export declarations failed. Fix compilation errors and sync.")
                                log.warn("Kotlin declarations unavailable: " + event["message"].asString)
                            }
                        }
                    }
                } finally {
                    if (isActive && process === child && !project.isDisposed) {
                        references.disconnected(child,"kjs reference service stopped. Use Tools → Sync kjs Project.")
                        live.disconnected(child)
                        hints = emptyMap()
                        npmIndex = emptyMap()
                        clients = emptyMap()
                        client = null
                        failure = "Node inference worker exited. Use Tools → Sync kjs Project."
                        log.warn(failure!!)
                    }
                }
            }
        } finally {
            if (process !== child) stop(child)
        }
    }

    private suspend fun navigate(child: Process, event: JsonObject) {
        val file = File(event["file"].asString)
        if (file.extension != "kt" || file.canonicalFile != file || models.none { file in it.kotlinFiles }) return
        val target = LocalFileSystem.getInstance().refreshAndFindFileByIoFile(file) ?: return
        val document = readAction { FileDocumentManager.getInstance().getDocument(target) } ?: return
        withContext(Dispatchers.EDT) {
            if (project.isDisposed || process !== child || !TrustedProjects.isProjectTrusted(project)) return@withContext
            val line = event["line"].asInt - 1
            val column = event["column"].asInt - 1
            if (line !in 0 until document.lineCount || column < 0) return@withContext
            val start = document.getLineStartOffset(line)
            val offset = start + column.coerceAtMost(document.getLineEndOffset(line) - start)
            val descriptor = OpenFileDescriptor(project, target, offset)
            FileEditorManager.getInstance(project).openTextEditor(descriptor, FileEditorOpenRequest.withFocus(true))
            if (!ApplicationManager.getApplication().isHeadlessEnvironment)
                WindowManager.getInstance().getFrame(project)?.toFront()
        }
    }

    private fun stop(child: Process) {
        runCatching { child.outputStream.close() }
        if (child.isAlive) child.onExit().orTimeout(4, TimeUnit.SECONDS).exceptionally {
            child.destroyForcibly()
        }
    }

    private fun disconnect() {
        val invalidate = imported != null
        compatibility.update(null)
        lastInputs = null
        dependencyNotice?.expire()
        dependencyNotice=null
        live.reset()
        projections.clear()
        embedded.clear()
        references.reset()
        editorImports = emptyMap()
        bindingInputs = emptySet()
        hints = emptyMap()
        npmIndex = emptyMap()
        clients = emptyMap()
        models = emptyList()
        environments = emptyList()
        variants = emptyList()
        requestedEnvironment = null
        selectedEnvironment = null
        client = null
        imported = null
        declarations = null
        val old = process
        process = null
        old?.let { stop(it) }
        if (!project.isDisposed) scope.launch(Dispatchers.EDT) {
            if (project.isDisposed || imported!=null) return@launch
            // Failed replacements must retire K2 views as well as the Node
            // process, even if a compatible replacement never arrives.
            if (invalidate) {
                writeAction {
                    project.messageBus.syncPublisher(KotlinModificationEvent.TOPIC)
                        .onModification(KotlinGlobalSourceOutOfBlockModificationEvent)
                }
                DaemonCodeAnalyzer.getInstance(project).restart(this@ProjectSync)
            }
            updateEnvironmentWidget(project)
        }
    }

    override fun dispose() = disconnect()
}
