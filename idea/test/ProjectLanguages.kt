package dev.kjs.query

import com.google.gson.JsonParser
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.readAction
import com.intellij.openapi.components.service
import com.intellij.openapi.project.DumbService
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.psi.PsiManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.jetbrains.kotlin.psi.KtFile
import java.io.File

// Two live IDE projects with the same module name, Kotlin file, TS signature,
// host plugin and Node bridge. Only B's engine hides underscore-prefixed keys.
internal suspend fun checkProjectLanguages(a:Project,root:File,verify:suspend (Project,KtFile,Boolean)->Unit) {
    val other=root.resolveSibling("shelf-language-b")
    val b=openTestProject(other,true)
    check(a!==b && !a.isDisposed)
    val first=a.service<ProjectSync>()
    val second=b.service<ProjectSync>()
    suspend fun ready(project:Project,sync:ProjectSync,version:String) {
        withTimeout(90000) {
            while (sync.imported?.runtime?.version!=version || sync.failure!=null || sync.syncing) delay(80)
        }
        withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
        check(sync.client!=null)
    }
    fun loader(sync:ProjectSync):ClassLoader {
        val runtime=checkNotNull(sync.imported?.runtime?.language)
        val client=checkNotNull(sync.client)
        val loader=runtime.runtime.javaClass.classLoader
        check(loader !== LanguageRuntime::class.java.classLoader)
        check(client.projection.javaClass.classLoader === ProjectSync::class.java.classLoader)
        check(loader === client.projection.engineLoader)
        check(loader === client.projection.operations().javaClass.classLoader)
        check(loader === client.projection.named.javaClass.classLoader)
        return loader
    }
    suspend fun source(project:Project,folder:File):KtFile {
        val vf=checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(folder.resolve("src/Book.kt")))
        return readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
    }
    val dir="node_modules/@evil-kt/kjs"
    val cli=root.resolve(dir)
    val alt=other.resolve(dir)
    val version=manifest(cli)["version"].asString
    val changed=manifest(alt)["version"].asString
    check(version!=changed)
    ready(b,second,changed)
    checkInstalledRuntime(b,other,checkNotNull(second.imported))
    check(first.notice==null && second.notice==null)
    checkCompatibilityRules(manifest(cli))
    val left=source(a,root)
    val right=source(b,other)
    val original=loader(first)
    val independent=loader(second)
    check(original!==independent)
    verify(a,left,true)
    verify(b,right,false)
    verify(a,left,true)
    println("[language] simultaneous: $version and $changed")
    val files=listOf("package.json",LANGUAGE_FILE,"compiler/fir/TypeProjection.kt")
    val fs=LocalFileSystem.getInstance()
    val watched=files.associateWith { checkNotNull(fs.refreshAndFindFileByIoFile(cli.resolve(it))) }
    val before=files.associateWith { cli.resolve(it).readBytes() }
    fun replace(bytes:Map<String,ByteArray>) {
        for ((path,content) in bytes) cli.resolve(path).writeBytes(content)
        VfsUtil.markDirtyAndRefresh(false,false,false,*bytes.keys.map { watched.getValue(it) }.toTypedArray())
    }
    suspend fun reject(message:String) {
        withTimeout(30000) { while (first.failure==null || first.notice==null) delay(100) }
        check(message in first.failure.orEmpty()) { first.failure.orEmpty() }
        check(first.imported==null && first.client==null && loader(second)===independent)
    }
    suspend fun updateRequirements(change:com.google.gson.JsonObject.()->Unit) {
        val old=first.imported
        val value=JsonParser.parseString(before.getValue("package.json").decodeToString()).asJsonObject
        value.getAsJsonObject("kjsIdea").change()
        replace(mapOf("package.json" to value.toString().toByteArray()))
        withTimeout(45000) { while (first.imported===old && first.failure==null) delay(80) }
    }
    try {
        // A same-version rebuild must also invalidate K2 and its call cache.
        replace(mapOf(LANGUAGE_FILE to root.resolveSibling("replacement.jar").readBytes()))
        withTimeout(90000) { while (first.imported?.runtime?.language?.runtime?.javaClass?.classLoader===original) delay(80) }
        ready(a,first,version)
        verify(a,left,false)
        check(loader(first)!==independent)
        replace(mapOf(LANGUAGE_FILE to root.resolveSibling("incomplete.jar").readBytes()))
        reject("Incomplete kjs language bundle")
        replace(mapOf(LANGUAGE_FILE to before.getValue(LANGUAGE_FILE)))
        ready(a,first,version)
        verify(a,left,true)
        println("[language] same-version change detected and incomplete bundle rejected")
        // A partial npm replacement must not keep serving stale types.
        replace(mapOf(LANGUAGE_FILE to alt.resolve(LANGUAGE_FILE).readBytes()))
        reject("does not match")
        verify(b,right,false)
        replace(files.associateWith { alt.resolve(it).readBytes() })
        ready(a,first,changed)
        check(loader(first)!==original && loader(first)!==independent)
        verify(a,left,false)
        println("[language] automatic replacement and separate same-version sessions")
        val incompatible=JsonParser.parseString(cli.resolve("package.json").readText()).asJsonObject
        incompatible.getAsJsonObject("kjsIdea").addProperty("language",999)
        replace(mapOf("package.json" to incompatible.toString().toByteArray()))
        reject("ABI 999")
        checkCompatibilityNotice(a,first,true)
        replace(before)
        ready(a,first,version)
        val warning:com.google.gson.JsonObject.()->Unit = {
            val optional=getAsJsonObject("capabilities").getAsJsonArray("optional")
            optional.remove(com.google.gson.JsonPrimitive(RENAME_FEATURE))
            optional.add("future-rename")
        }
        updateRequirements(warning)
        ready(a,first,version)
        checkCompatibilityNotice(a,first,false)
        check(first.failure==null && !first.references.renameEnabled)
        check(first.compatibility.status!!.missing.contains("future-rename"))
        verify(a,left,true)
        val report=checkNotNull(first.compatibility.status)
        withContext(Dispatchers.EDT) { first.compatibility.ignore(report) }
        check(first.notice==null && first.compatibility.status==report)
        // A matching optional warning can be suppressed, never an error.
        val newer=JsonParser.parseString(before.getValue("package.json").decodeToString()).asJsonObject.apply {
            addProperty("version","999.1.0")
            getAsJsonObject("kjsIdea").addProperty("minPluginVersion","999.0.0")
        }
        replace(mapOf("package.json" to newer.toString().toByteArray()))
        reject("999.0.0")
        checkCompatibilityNotice(a,first,true)
        check(first.notice!!.actions.any { "999.1.0" in it.templatePresentation.text.orEmpty() })
        check(first.compatibility.status?.download=="$RELEASES/download/v999.1.0/kjs-idea-999.1.0.zip")
        updateRequirements(warning)
        ready(a,first,version)
        check(first.notice==null && !first.references.renameEnabled)
        updateRequirements { getAsJsonObject("capabilities").getAsJsonArray("optional").add("future-keys") }
        ready(a,first,version)
        checkCompatibilityNotice(a,first,false)
        check(first.references.renameEnabled)
        updateRequirements { getAsJsonObject("capabilities").getAsJsonArray("required").add("future-core") }
        reject("future-core")
        checkCompatibilityNotice(a,first,true)
        check(second.notice==null && loader(second)===independent)
        println("[compatibility] warning ignored per feature set; mandatory errors and peer project unaffected")
    } finally { replace(before) }
    ready(a,first,version)
    verify(a,left,true)
    check(first.notice==null && loader(second)===independent)
    withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(b) }
    check(second.imported==null && second.client==null)
    verify(a,left,true)
    println("[language] incompatible version rejected, original engine restored, peer detached")
}
