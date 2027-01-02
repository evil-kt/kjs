package dev.kjs.query

import com.google.gson.JsonObject
import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.writeAction
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiFile
import kotlinx.coroutines.*
import java.util.concurrent.atomic.AtomicLong

internal data class EmbeddedRegion(val start:Int, val end:Int, val prefix:String, val suffix:String, val replaceSyntax:Boolean)
internal data class EmbeddedView(val source:String, val regions:List<EmbeddedRegion>, val anchor:String,
    val imports:List<String>,val analysisStart:Int,val prefix:String,val suffix:String) {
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
        @Volatile var extra = ""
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
        val first = row["analysisStart"]?.asInt ?: 0
        require(first == 0 || first in regions.indices)
        return EmbeddedView(text,regions,anchor,imports(row),first,row["prefix"]?.asString.orEmpty(),row["suffix"]?.asString.orEmpty())
    }
    fun get(file:PsiFile):EmbeddedView? {
        val path = file.originalFile.virtualFile?.path ?: return null
        val item = owners[path]?.current ?: return null
        return item.forText(file.viewProvider.contents)
    }

    // Pass only extra binding names through the existing project import
    // refresh. Kotlin handles aliases, removals and ordinary Kotlin imports
    // immediately in memory. No unsaved source body is sent for a sync.
    fun owns(path:String) = path in owners
    @Synchronized fun pending(path:String):Boolean = owners[path]?.let {
        it.pending!=null || it.job?.isActive==true
    } == true
    fun additions():Map<String,String> = owners.mapNotNull { (path,owner) ->
        owner.extra.takeIf { it.isNotEmpty() }?.let { path to it }
    }.toMap()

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
                old.current?.source?.contentEquals(document.immutableCharSequence)==true) {
                current.current=old.current
                current.extra=old.extra
            } else edited(path,document)
        }
    }

    // A replacement spanning multiple shreds can collapse a window's
    // range markers, even if another edit restores the text before commit.
    fun beforeEdit(path:String, event:DocumentEvent) {
        val state = owners[path]?.current ?: return
        val left = event.offset
        val right = left+event.oldLength
        if (state.regions.none { left<it.start && right>it.start || left<it.end && right>it.end }) return
        val file = PsiDocumentManager.getInstance(project).getCachedPsiFile(event.document) ?: return
        // The result cached on each host is keyed by the file's PSI stamp.
        // Clearing the window list alone would leave those results reusable.
        file.clearCaches()
        InjectedLanguageManager.getInstance(project).dropFileCaches(file)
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

    suspend fun accept(child:Process,event:JsonObject, refreshImports:()->Unit) {
        val path = event["file"].asString
        val owner = owners[path] ?: return
        val revision = event["revision"].asLong
        val pending = synchronized(this) { owner.pending } ?: return
        if (child !== owner.process || pending.first != revision || owner.module != event["module"].asString) return
        val next = if (event.has("error")) null else view(event,pending.second,owner.anchor)
        val extra = next?.let { additionalBindings(owner.imports,it.imports) } ?: owner.extra
        withContext(Dispatchers.EDT) {
            if (project.isDisposed || !TrustedProjects.isProjectTrusted(project)) return@withContext
            var changed = false
            val file = writeAction {
                synchronized(this@EmbeddedDocuments) {
                    if (owners[path] !== owner || owner.pending !== pending) return@writeAction null
                    owner.pending = null
                    // Even undoing to the same source can move the host's
                    // range markers. Invalidate the previous document window.
                    owner.current = next
                    changed = owner.extra != extra
                    owner.extra = extra
                }
                val vf = LocalFileSystem.getInstance().findFileByPath(path) ?: return@writeAction null
                val doc = FileDocumentManager.getInstance().getCachedDocument(vf) ?: return@writeAction null
                val host = PsiDocumentManager.getInstance(project).getPsiFile(doc) ?: return@writeAction null
                host.clearCaches()
                InjectedLanguageManager.getInstance(project).dropFileCaches(host)
                host
            }
            if (changed) refreshImports()
            if (file != null) DaemonCodeAnalyzer.getInstance(project).restart(file)
        }
    }
}


// Only the imported symbol affects JS binding discovery. An alias is local
// to the host fragment. Leave quoted segments (including spaces) intact.
internal fun additionalBindings(saved:List<String>, live:List<String>):String {
    fun bindings(lines:List<String>) = lines.mapNotNull { line ->
        val target = line.removePrefix("import").trim()
            .replace(Regex("""\s+as\s+(?:`[^`]+`|[\p{L}\d_]+)$"""),"")
        if (target.startsWith('`') || target.substringBefore('.') in setOf("npm","node","local"))
            "import $target" else null
    }.toSet()
    return (bindings(live)-bindings(saved)).sorted().joinToString("\n")
}
