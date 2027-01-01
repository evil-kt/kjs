package dev.kjs.query

import com.google.gson.JsonParser
import com.intellij.codeInsight.navigation.actions.GotoDeclarationAction
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VfsUtil
import kotlinx.coroutines.delay
import kotlinx.coroutines.withTimeout
import com.intellij.openapi.application.EDT
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.project.Project
import com.intellij.openapi.components.service
import com.intellij.ide.impl.OpenProjectTask
import com.intellij.ide.impl.ProjectUtil
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.openapi.wm.StatusBarWidget
import com.intellij.psi.PsiDocumentManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.jetbrains.kotlin.psi.KtFile
import java.io.File

internal suspend fun awaitSettledImports(sync:ProjectSync) {
    withTimeout(120_000) {
        while (sync.syncing) {
            check(sync.failure==null) { sync.failure.orEmpty() }
            delay(100)
        }
    }
}

internal fun checkInstalledRuntime(project:Project,root:File,model:IdeaModel) {
    val cli=root.resolve("node_modules/@evil-kt/kjs")
    check(model.runtime.home==cli.canonicalFile && cli.canonicalFile.startsWith(root))
    val version=manifest(cli)["version"].asString
    check(model.runtime.version==version)
    if (model.runtime.protocol!=null) check(!model.runtime.nodeVersion.isNullOrEmpty())
    if (manifest(cli).getAsJsonObject("kjsIdea")?.has("language")==true) {
        val runtime=checkNotNull(model.runtime.language).runtime
        check(runtime.javaClass.classLoader!==ProjectSync::class.java.classLoader)
        project.service<ProjectSync>().client?.let { client ->
            check(client.projection.javaClass.classLoader===ProjectSync::class.java.classLoader)
            check(client.projection.engineLoader===runtime.javaClass.classLoader)
            check(dev.evilkt.kmr.type.KType::class.java.isAssignableFrom(TsType::class.java))
            check(client.projection.operations().javaClass.classLoader===runtime.javaClass.classLoader)
        }
    }
    check(model.options["version"]==if (root.name.startsWith("shelf-language-")) "2.4.21" else "2.5.0")
    val factory=EnvironmentWidgetFactory()
    check(factory.isAvailable(project))
    val widget=factory.createWidget(project).getPresentation() as StatusBarWidget.TextPresentation
    check("kjs $version" in widget.getText())
    println("[installed] ${widget.getText()} · ${widget.getTooltipText()} via ${model.runtime.node}")
}

internal suspend fun checkInstalledNavigation(project:Project,files:Map<String,KtFile>) = withContext(Dispatchers.EDT) {
    val manager=PsiDocumentManager.getInstance(project)
    for ((file,call,expected) in listOf(
        Triple("Shelf.kt","findBook(key)","catalog.ts"),
        Triple("Shelf.kt","statusLabel(pages","readingStatus.js"),
        Triple("BookCover.kt","capitalize(it)","shared.d.ts")
    )) {
        val doc=checkNotNull(manager.getDocument(files.getValue(file)))
        val editor=EditorFactory.getInstance().createEditor(doc,project)
        try {
            val offset=doc.text.indexOf(call).also { check(it>=0) }+1
            val targets=GotoDeclarationAction.findAllTargetElements(project,editor,offset).orEmpty()
            val name=call.substringBefore('(')
            println("[installed] $name → "+targets.map { it.containingFile.name+"@"+it.textOffset })
            check(targets.any { target ->
                val source=target.containingFile
                source.name==expected && source.text.startsWith(name,target.textOffset)
            }) { "Navigation failed for $file → $name in $expected" }
        } finally { EditorFactory.getInstance().releaseEditor(editor) }
    }
}

// Change only the dependency manifest. The IDE watcher must reject an
// unsupported protocol before running Node and recover without a manual sync.
internal suspend fun checkRuntimeReplacement(sync:ProjectSync,root:File) {
    val current=checkNotNull(sync.imported)
    val cli=root.resolve("node_modules/@evil-kt/kjs/package.json")
    val before=cli.readText()
    val vf=checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(cli))
    fun replace(text:String) {
        cli.writeText(text)
        VfsUtil.markDirtyAndRefresh(false,false,false,vf)
    }
    val incompatible=JsonParser.parseString(before).asJsonObject.apply {
        addProperty("version","99.0.0")
        getAsJsonObject("kjsIdea").addProperty("protocol",99)
    }
    val shelf=root.resolve("src/Shelf.kt").canonicalPath
    try {
        if (current.runtime.protocol==CURRENT_PROTOCOL) {
            check(sync.live.tracks(shelf))
            val partial=JsonParser.parseString(before).asJsonObject
            val optional=partial.getAsJsonObject("kjsIdea").getAsJsonObject("capabilities").getAsJsonArray("optional")
            optional.remove(com.google.gson.JsonPrimitive(LIVE_FEATURE))
            optional.add("live-typescript-next")
            replace(partial.toString())
            withTimeout(120_000) {
                while (sync.compatibility.status?.degraded!=true || sync.declarations==null) delay(100)
            }
            check(sync.failure==null && sync.client!=null && sync.references.renameEnabled)
            check(!sync.live.tracks(shelf) && File(checkNotNull(sync.declarations)).isFile)
            check(sync.notice?.type==com.intellij.notification.NotificationType.WARNING)
            println("[compatibility] disabled live TS only; saved declarations, references and Kotlin retained")
        }
        replace(incompatible.toString())
        withTimeout(25_000) {
            while (sync.failure==null || sync.notice==null) delay(100)
        }
        check(sync.imported==null && sync.client==null)
        check("99.0.0" in sync.failure.orEmpty() && "protocol 99" in sync.failure.orEmpty())
    } finally { replace(before) }
    withTimeout(120_000) {
        while (sync.imported==null || sync.declarations==null) delay(100)
    }
    check(sync.failure==null && sync.notice==null)
    val restored = checkNotNull(sync.imported).runtime
    check(restored.copy(language=null)==current.runtime.copy(language=null) && sync.client!=null)
    check(restored.language?.sha256==current.runtime.language?.sha256)
    if (restored.protocol==CURRENT_PROTOCOL) check(sync.live.tracks(shelf) && sync.references.renameEnabled)
    println("[installed] incompatible CLI rejected and original version automatically restored")
}


internal suspend fun openTestProject(root:File,fromDisk:Boolean):Project {
    if (fromDisk) {
        check(System.getenv("KJS_NODE")==null && System.getenv("KJS_SOCKET")==null)
        check(root.resolve("tsconfig.json").isFile && !root.resolve(".kjs-idea").exists() && !root.resolve(".kjs").exists())
        check(ProjectSync::class.java.classLoader!==ShelfStarter::class.java.classLoader)
    } else if (root.name != "shelf-overlay") check(!File(root, "tsconfig.json").exists() && !File(root, ".kjs").exists())
    val target=if (fromDisk) root else root.resolve("kotlin.json")
    val project = checkNotNull(ProjectUtil.openOrImportAsync(target.toPath(), OpenProjectTask {
        forceOpenInNewFrame = true
    }))
    check(project.basePath?.let(::File)?.canonicalFile == root)
    println("[shelf] opened, trusted=${TrustedProjects.isProjectTrusted(project)}")
    if (fromDisk) withTimeout(60_000) {
        while(project.getServiceIfCreated(ProjectSync::class.java)==null) delay(100)
    }
    return project
}

internal suspend fun checkImportUndo(sync:ProjectSync,root:File,pending:String,original:String,
                                     editCover:suspend (String)->Unit) {
    // Undo an unsaved import while the Node worker is still building
    // the next model, before it publishes the reverse declarations.
    val cache=root.resolve(".kjs")
    fun stages()=cache.listFiles().orEmpty().filter { it.name.startsWith("idea-") }.toSet()
    val oldStages=stages()
    val client=sync.client
    editCover(pending)
    try {
        withTimeout(30_000) { while ((stages()-oldStages).isEmpty()) delay(25) }
    } finally { editCover(original) }
    withTimeout(120_000) {
        while (sync.client===client || sync.declarations==null ||
            root.resolve(".kjs-idea/kotlin/bindings").walkTopDown().any {
                it.extension=="kt" && it.isFile && "package local.extra" in it.readText()
            }) {
            check(sync.failure==null) { sync.failure.orEmpty() }
            delay(150)
        }
    }
}
