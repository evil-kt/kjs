package dev.kjs.query

import com.google.gson.JsonObject
import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.writeAction
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.editor.Document
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiFile
import kotlinx.coroutines.*
import java.util.concurrent.atomic.AtomicLong

internal data class EmbeddedRegion(val start:Int, val end:Int, val prefix:String, val suffix:String, val replaceSyntax:Boolean)
internal data class EmbeddedView(val source:String, val regions:List<EmbeddedRegion>, val anchor:String) {
    // Completion prepares a private PSI copy with a dummy identifier. Only
    // carry ranges across one edit contained entirely in one Kotlin span.
    // Structural changes must wait for the host provider to parse the text.
    fun forText(text:CharSequence):EmbeddedView? {
        if (regions.isEmpty()) return null
        if (source.contentEquals(text)) return this
        val delta=text.length-source.length
        var start=0
        val limit=minOf(source.length,text.length)
        while (start<limit && source[start]==text[start]) start++
        var end=source.length
        while (end>start && end+delta>start && source[end-1]==text[end+delta-1]) end--
        val index=regions.indexOfFirst { start>=it.start && end<=it.end && it.end+delta>it.start }
        if (index<0) return null
        return copy(source=text.toString(),regions=regions.mapIndexed { i,r -> when {
            i<index -> r
            i==index -> r.copy(end=r.end+delta)
            else -> r.copy(start=r.start+delta,end=r.end+delta)
        } })
    }
}

// Do not run project code or wait on Node from an injection / completion callback.
// Results belong to one project worker, module, host path and buffer revision.
internal class EmbeddedDocuments(private val project:Project, private val scope:CoroutineScope) {
    private class Owner(val process:Process, val module:String, val anchor:String, val imports:List<String>) {
        @Volatile var current:EmbeddedView? = null
        var pending:Pair<Long,String>? = null
        var job:Job? = null
    }
    private val clock = AtomicLong()
    @Volatile private var owners = emptyMap<String,Owner>()
    @Volatile var extensions = emptySet<String>()
        private set

    private fun imports(row:JsonObject) = row.getAsJsonArray("imports").map { it.asString }
    private fun view(row:JsonObject, text:String, anchor:String):EmbeddedView {
        var last = 0
        val regions = row.getAsJsonArray("regions").map { part ->
            val item = part.asJsonObject
            val start = item["start"].asInt
            val end = item["end"].asInt
            require(start >= last && end > start && end <= text.length)
            last = end
            EmbeddedRegion(start,end,item["prefix"].asString,item["suffix"].asString,item["replaceSyntax"].asBoolean)
        }
        return EmbeddedView(text,regions,anchor)
    }
    fun get(file:PsiFile):EmbeddedView? {
        val path = file.originalFile.virtualFile?.path ?: return null
        val item = owners[path]?.current ?: return null
        return item.forText(file.viewProvider.contents)
    }

    @Synchronized fun clear() {
        owners.values.forEach { it.job?.cancel() }
        owners = emptyMap()
        extensions = emptySet()
    }

    @Synchronized fun install(child:Process, records:List<JsonObject>) {
        val previous = owners
        clear()
        val next = mutableMapOf<String,Owner>()
        val kinds = mutableSetOf<String>()
        for (record in records) {
            val docs = record.getAsJsonObject("embedded") ?: continue
            docs.getAsJsonArray("extensions").forEach { kinds.add(it.asString.removePrefix(".")) }
            for (element in docs.getAsJsonArray("documents")) {
                val doc = element.asJsonObject
                val path = doc["file"].asString
                val name = doc["anchor"].asString
                require(name.matches(Regex("Embedded_[a-f0-9]{20}\\.kt")))
                val owner = Owner(child,record["module"].asString,record["generated"].asString + "/" + name,imports(doc))
                owner.current = view(doc,doc["source"].asString,owner.anchor)
                check(next.put(path,owner) == null) { "Duplicate embedded document: $path" }
            }
        }
        owners = next
        extensions = kinds
        for (document in FileDocumentManager.getInstance().unsavedDocuments) {
            val path = FileDocumentManager.getInstance().getFile(document)?.path ?: continue
            val old = previous[path]
            val current = next[path] ?: continue
            if (old?.anchor==current.anchor && old.imports==current.imports &&
                old.current?.source?.contentEquals(document.immutableCharSequence)==true) current.current=old.current
            edited(path,document)
        }
    }

    @Synchronized fun edited(path:String, document:Document):Boolean {
        val owner = owners[path] ?: return false
        val revision = clock.incrementAndGet()
        val text = document.immutableCharSequence
        owner.job?.cancel()
        owner.pending = null
        owner.job = scope.launch(Dispatchers.IO) {
            delay(55)
            if (!TrustedProjects.isProjectTrusted(project)) return@launch
            val source = text.toString()
            val request = JsonObject().apply {
                addProperty("event","embedded")
                addProperty("module",owner.module)
                addProperty("file",path)
                addProperty("revision",revision)
                addProperty("text",source)
            }
            synchronized(this@EmbeddedDocuments) {
                if (owners[path] !== owner || !isActive) return@launch
                owner.pending = revision to source
            }
            try {
                synchronized(owner.process) {
                    owner.process.outputStream.write((request.toString()+"\n").toByteArray())
                    owner.process.outputStream.flush()
                }
            } catch (e:java.io.IOException) {
                if (owner.process.isAlive) logger<EmbeddedDocuments>().warn("Embedded document worker unavailable",e)
            }
        }
        return true
    }

    suspend fun accept(child:Process,event:JsonObject) {
        val path = event["file"].asString
        val owner = owners[path] ?: return
        val revision = event["revision"].asLong
        val pending = synchronized(this) { owner.pending } ?: return
        if (child !== owner.process || pending.first != revision || owner.module != event["module"].asString) return
        val next = when {
            event.has("error") -> null
            imports(event) != owner.imports -> null // Import graph changes require a saved-file sync.
            else -> view(event,pending.second,owner.anchor)
        }
        withContext(Dispatchers.EDT) {
            if (project.isDisposed || !TrustedProjects.isProjectTrusted(project)) return@withContext
            val file = writeAction {
                synchronized(this@EmbeddedDocuments) {
                    if (owners[path] !== owner || owner.pending !== pending) return@writeAction null
                    owner.pending = null
                    owner.current = next
                }
                val vf = LocalFileSystem.getInstance().findFileByPath(path) ?: return@writeAction null
                val doc = FileDocumentManager.getInstance().getCachedDocument(vf) ?: return@writeAction null
                val host = PsiDocumentManager.getInstance(project).getPsiFile(doc) ?: return@writeAction null
                InjectedLanguageManager.getInstance(project).dropFileCaches(host)
                host
            }
            if (file != null) DaemonCodeAnalyzer.getInstance(project).restart(file)
        }
    }
}
