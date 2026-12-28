package dev.kjs.query

import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiManager
import org.jetbrains.kotlin.psi.KtFile
import java.io.File
import java.util.concurrent.ConcurrentHashMap

internal data class LiveAnalysis(
    val sources: Map<String,LiveSource>,
    val changes: Map<String,Map<LiveKey,String?>> = emptyMap(),
    val declarations: Map<String,String> = emptyMap(),
    val analyzed: Set<String> = emptySet(),
    val exports: Int = 0,
    val incomplete: Map<String,Map<LiveKey,String>> = emptyMap()
)

internal class LiveModule(
    val name: String, val baseline: LiveAnalysis, val units: List<LiveUnit>, val consumers: Set<String>,
    private val projectionAnnotations:Set<String> = emptySet()
) {
    private val single = units.singleOrNull()?.takeIf { it.kotlin==null }
    private val destinations = if (single!=null) baseline.sources.keys.associateWith { single.path }
        else units.mapNotNull { unit -> unit.kotlin?.let { it to unit.path } }.toMap()
    private val byPath = units.associateBy { it.path }
    private val lookups = LiveLookups(baseline.sources)
    private val normalized = ConcurrentHashMap<String,Map<LiveKey,String>>()
    var current = baseline
        private set

    fun commit(result:LiveAnalysis,dirty:Set<String>) {
        if (result===current) return
        for (path in dirty) {
            val old = current.sources[path] ?: continue
            lookups.replace(path,old,result.sources.getValue(path))
        }
        current = result
    }

    // Warm only exports actually referenced from an open client. Comparing
    // normalized FIR signatures lets a body-only edit keep the exact original
    // declaration (including imports, metadata and the backend's formatting).
    fun prepare(project:Project, uses:Set<ExportKey>) {
        val wanted = uses.mapTo(mutableSetOf()) {
            if (it.kind=="property") LiveKey("class",it.owner) else LiveKey(it.kind,it.name)
        }
        val paths = if (single!=null) baseline.sources.keys else uses.mapNotNullTo(linkedSetOf()) { it.kotlin }
        for (path in paths) {
            val unit = byPath[destinations[path]] ?: continue
            val keys = baseline.sources.getValue(path).symbols.mapNotNullTo(mutableSetOf()) { it.key }
            keys.retainAll(wanted)
            keys.removeAll(normalized[path].orEmpty().keys)
            if (keys.isEmpty()) continue
            val vf = LocalFileSystem.getInstance().findFileByPath(path) ?: continue
            val document = FileDocumentManager.getInstance().getCachedDocument(vf)
            if (document!=null && FileDocumentManager.getInstance().isDocumentUnsaved(document)) continue
            val file = PsiManager.getInstance(project).findFile(vf) as? KtFile ?: continue
            if (file.liveSource(projectionAnnotations)!=baseline.sources[path]) continue
            val signatures = FirExports(unit,destinations).read(file,keys,mutableMapOf())
            normalized.merge(path,signatures) { old,fresh -> old + fresh }
        }
    }

    // This function is safe to restart after a cancelled read action. Only
    // commit a completed result after checking the document generation.
    // Keep independent Kotlin edits and the framework's latest complete set.
    // Work from the compiler baseline so a removed projection cannot linger.
    fun declarations(analysis:LiveAnalysis, providers:LiveValues?):Map<String,String> {
        if (providers.isNullOrEmpty()) return analysis.declarations
        val drafts=analysis.declarations.toMutableMap()
        val grouped=providers.values.flatten().groupBy { destinations[it.source] }
        for (unit in units) {
            val previous=unit.ranges.filter { it.plugin in providers.keys }
            val current=grouped[unit.path].orEmpty()
            if (previous.isEmpty() && current.isEmpty()) continue
            val edits=linkedMapOf<LiveKey,String?>()
            for ((path,group) in analysis.changes) if (destinations[path]==unit.path) edits.putAll(group)
            for (r in previous) edits[r.key]=null
            for (v in current) {
                val key=LiveKey("property",v.name)
                if (unit.ranges.any { it.key.name==v.name && it.plugin !in providers.keys } || edits[key]!=null)
                    throw PendingExport("Conflicting JS export "+v.name)
                edits[key]=v.declaration
            }
            drafts[unit.path]=unit.render(edits)
        }
        return drafts
    }

    fun refresh(project:Project, dirty: Set<String>): LiveAnalysis {
        val next = current.sources.toMutableMap()
        val psi = PsiManager.getInstance(project)
        val manager = PsiDocumentManager.getInstance(project)
        val parsed = mutableMapOf<String,KtFile>()
        fun source(path:String) = parsed.getOrPut(path) {
            val file = LocalFileSystem.getInstance().findFileByPath(path)
                ?: throw PendingExport("Kotlin source moved. Sync the project.")
            val doc = FileDocumentManager.getInstance().getCachedDocument(file)
            if (doc!=null && !manager.isCommitted(doc)) throw PendingExport("Waiting for Kotlin PSI")
            psi.findFile(file) as? KtFile ?: throw PendingExport("Kotlin PSI is unavailable")
        }
        for (path in dirty) next[path] = source(path).liveSource(projectionAnnotations)
        if (next==baseline.sources) return baseline
        val impacted = lookups.affectedExports(current.sources,next,dirty).toMutableMap()
        for ((path,problems) in current.incomplete)
            impacted[path] = impacted[path].orEmpty() + problems.keys
        if (impacted.isEmpty()) return current.copy(sources=next,analyzed=emptySet(),exports=0)
        val changes = current.changes.toMutableMap()
        val rendered = current.declarations.toMutableMap()
        val changedUnits = mutableSetOf<String>()
        val incomplete = mutableMapOf<String,Map<LiveKey,String>>()
        for ((path,keys) in impacted) {
            val unit = byPath[destinations[path]]
                ?: throw PendingExport("No TS declaration entry for " + File(path).name)
            val problems = mutableMapOf<LiveKey,String>()
            val signatures = FirExports(unit,destinations).read(source(path),keys,problems)
            if (problems.isNotEmpty()) incomplete[path] = problems
            val edits = changes[path].orEmpty().toMutableMap()
            for (key in keys) {
                if (key in problems) continue
                val signature = signatures[key]
                val original = baseline.sources.getValue(path).symbols.any { it.key==key }
                if (signature==null && !original || signature!=null && signature==normalized[path]?.get(key))
                    edits.remove(key)
                else edits[key]=signature
            }
            if (edits.isEmpty()) changes.remove(path) else changes[path] = edits
            changedUnits.add(unit.path)
        }
        for (target in changedUnits) {
            val unit = byPath.getValue(target)
            val edits = linkedMapOf<LiveKey,String?>()
            for ((path,group) in changes) if (destinations[path]==target) {
                for ((key,replacement) in group) {
                    if (key in edits && replacement!=null && edits[key]!=null)
                        throw PendingExport("Ambiguous export " + key.name)
                    if (replacement!=null || key !in edits) edits[key]=replacement
                }
            }
            val text = unit.render(edits)
            if (text==unit.original) rendered.remove(target) else rendered[target]=text
        }
        return LiveAnalysis(next,changes,rendered,impacted.keys,impacted.values.sumOf { it.size },incomplete)
    }
}
