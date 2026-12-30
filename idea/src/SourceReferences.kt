package dev.kjs.query

import com.google.gson.JsonObject
import dev.evilkt.kmr.compiler.DeclarationRole
import dev.evilkt.kmr.compiler.UsageRole
import dev.evilkt.kmr.compiler.Span
import dev.evilkt.kmr.ide.DocumentVersion
import dev.kjs.dev.jsEntry
import dev.kjs.dev.publicJsMember
import com.google.gson.JsonArray
import com.intellij.codeInsight.navigation.actions.GotoDeclarationHandler
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.application.readAction
import com.intellij.openapi.application.smartReadAction
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.TextRange
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.*
import com.intellij.psi.impl.FakePsiElement
import com.intellij.psi.search.searches.ReferencesSearch
import com.intellij.refactoring.rename.RenamePsiElementProcessor
import com.intellij.refactoring.rename.RenameUtil
import com.intellij.util.IncorrectOperationException
import com.intellij.util.Processor
import com.intellij.util.QueryExecutor
import kotlinx.coroutines.*
import org.jetbrains.kotlin.idea.references.mainReference
import org.jetbrains.kotlin.psi.*
import org.jetbrains.kotlin.psi.psiUtil.getParentOfType
import org.jetbrains.kotlin.lexer.KtTokens
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.ConcurrentHashMap

internal fun Project.links() = getServiceIfCreated(ProjectSync::class.java)?.references
private fun fileAt(path: String) = LocalFileSystem.getInstance().findFileByPath(path)
private fun Project.psi(path: String) = fileAt(path)?.let { PsiManager.getInstance(this).findFile(it) }
private fun digest(text: String) = java.util.HexFormat.of().formatHex(
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray()))

private fun KtModifierListOwner.annotation(name:String) = annotationEntries.firstOrNull { it.shortName?.asString() == name }
private fun KtNamedDeclaration.exportName():String? {
    val rename = annotation("JsName") ?: return name
    return rename.valueArguments.singleOrNull()?.getArgumentExpression()?.text?.removeSurrounding("\"")
}
private fun KtClass.sourceProperties():List<KtNamedDeclaration> = buildList {
    addAll(primaryConstructorParameters.filter { it.hasValOrVar() })
    addAll(declarations.filterIsInstance<KtProperty>())
}

// The Node provider is driven asynchronously. Native searches perform local
// PSI reads only, so no read action waits for TS, Vue or another process.
internal class SourceReferences(private val project:Project,private val scope:CoroutineScope) {
    @Volatile var renameEnabled=false
        private set
    private val revision = AtomicLong()
    private val tracked = ConcurrentHashMap<ExportKey,SmartPsiElementPointer<KtNamedDeclaration>>()
    @Volatile private var child:Process? = null
    @Volatile private var files = emptySet<String>()
    @Volatile private var destinations = emptyMap<Pair<String,String>,List<SourceTarget>>()
    @Volatile private var bridges = emptyMap<String,String>()
    @Volatile private var runtimes = emptyMap<String,String>()
    @Volatile private var importedMembers = emptyList<ForeignMember>()
    @Volatile private var modules = emptyMap<String,List<String>>()
    @Volatile private var owners = emptyMap<String,String>()
    @Volatile private var drafts = emptyMap<String,String>()
    @Volatile private var awaitingDeclaration = false
    @Volatile private var projectedFiles = emptySet<String>()
    @Volatile private var snapshot:ReferenceSnapshot? = null
    @Volatile private var ready = false
    @Volatile var failure:String? = null
        private set
    private var delayed:Job? = null
    val current get() = snapshot?.takeIf { it.revision == revision.get() }
    fun liveKeys(module:String): Map<String,String> {
        if (tracked.isEmpty()) return emptyMap()
        val names = mutableMapOf<String,String>()
        for ((key,pointer) in tracked) {
            if (key.module!=module || key.firKey==null || key.original!=key.declared) continue
            val now = pointer.element?.exportName() ?: continue
            if (now!=key.original) names[key.firKey] = now
        }
        return names
    }
    fun hasImports(file:KtFile) = bridges.isNotEmpty() && modules.values.any { file.virtualFile?.path in it }
    @Synchronized fun reset() {
        renameEnabled=false
        revision.incrementAndGet()
        delayed?.cancel()
        ready = false
        child = null
        snapshot = null
        tracked.clear()
        files = emptySet()
        bridges = emptyMap()
        runtimes = emptyMap()
        importedMembers = emptyList()
        destinations = emptyMap()
        modules = emptyMap()
        owners = emptyMap()
        drafts = emptyMap()
        awaitingDeclaration = false
        projectedFiles = emptySet()
        failure = null
    }
    // A lost worker cannot establish that there are no foreign usages.
    // Keep just enough of the model to guard renames until the next sync.
    @Synchronized fun disconnected(process:Process, message:String) {
        if (process !== child) return
        val previous = owners
        reset()
        owners = previous
        failure = message
    }
    fun install(process:Process, records:List<JsonObject>, allowRename:Boolean) {
        reset()
        renameEnabled=allowRename
        files = records.flatMap { r -> r.getAsJsonArray("consumers")?.map { it.asString }.orEmpty() }.toSet()
        modules = records.associate { r -> r["module"].asString to r.getAsJsonArray("files").map { it.asString } }
        owners = buildMap {
            for (r in records) if (r["reverse"]?.asBoolean==true) {
                val module = r["module"].asString
                for (file in modules[module].orEmpty()) put(file,module)
            }
        }
        bridges = records.flatMap { it.getAsJsonArray("bridges")?.toList().orEmpty() }.associate {
            it.asJsonObject["generated"].asString to it.asJsonObject["file"].asString
        }
        runtimes = records.flatMap { it.getAsJsonArray("bridges")?.toList().orEmpty() }.mapNotNull {
            val bridge = it.asJsonObject
            bridge["generated"].asString to (bridge["runtime"]?.asString ?: return@mapNotNull null)
        }.toMap()
        val members = mutableListOf<ForeignMember>()
        destinations = buildMap<Pair<String,String>,MutableList<SourceTarget>> {
            for (record in records) for (entry in record.getAsJsonArray("bridges")?.toList().orEmpty()) {
                val bridge = entry.asJsonObject
                for (item in bridge.getAsJsonArray("members") ?: JsonArray()) {
                    val d = item.asJsonObject
                    val name = d["member"].asString
                    val source = d.getAsJsonObject("source")?.let {
                        SourceTarget(it["file"].asString,it["offset"].asInt,name)
                    }
                    members += ForeignMember(record["module"].asString,bridge["generated"].asString,d["name"].asString,
                        name,SourceTarget(d["file"].asString,d["offset"].asInt,d["identifier"]?.asString ?: name,source),
                        d["operation"]?.asString)
                }
                for (item in bridge.getAsJsonArray("targets")?.toList().orEmpty()) {
                    val target = item.asJsonObject
                    val name=target["identifier"]?.asString
                    val source=target.getAsJsonObject("source")?.let {
                        SourceTarget(it["file"].asString,it["offset"].asInt,name)
                    }
                    val key=bridge["generated"].asString to target["name"].asString
                    getOrPut(key) { mutableListOf() }.add(
                        SourceTarget(target["file"].asString,target["offset"].asInt,name,source))
                }
            }
        }
        importedMembers = members
        child = process
    }
    fun start(process:Process) {
        if (process !== child || files.isEmpty() && owners.isEmpty() && importedMembers.isEmpty()) return
        ready = true
        refresh(0)
    }
    fun edited(path:String) {
        // Kotlin's in-place renamer edits and rolls back a temporary name
        // before the real RenameProcessor searches for the original usages.
        // Keep the foreign snapshot valid across both steps. The first real
        // JS/TS/Vue write (also on undo/redo) schedules the new snapshot,
        // and refresh reads the final Kotlin names after the write command.
        if (path in files || path in projectedFiles) refresh(180)
    }
    // During consecutive renames and undo the previous FIR draft may still
    // name the property differently from every physical consumer. Don't
    // publish that intermediate join. Keep the in-place renamer's current
    // snapshot until the first real consumer write invalidates it.
    @Synchronized fun declarationPending(process: Process, path: String) {
        if (process === child && tracked.keys.any { it.kotlin==null || it.kotlin==path })
            awaitingDeclaration = true
    }
    @Synchronized fun declarationFailed(process: Process, message: String) {
        if (process !== child || !awaitingDeclaration) return
        awaitingDeclaration = false
        publish(revision.incrementAndGet(),null,message)
    }
    @Synchronized fun changedDeclarations(process:Process, replacements:Map<String,String>) {
        if (process !== child || (!awaitingDeclaration && replacements == drafts)) return
        awaitingDeclaration = false
        drafts = replacements
        refresh(0)
    }
    @Synchronized private fun refresh(wait:Long) {
        val epoch = revision.incrementAndGet()
        val target = child ?: return
        if (!ready) return
        delayed?.cancel()
        delayed = scope.launch(Dispatchers.IO) {
            delay(wait)
            val message = readAction {
                val data = JsonObject()
                val manager = FileDocumentManager.getInstance()
                for (doc in manager.unsavedDocuments) {
                    val path = manager.getFile(doc)?.path ?: continue
                    if (path in files) data.addProperty(path,doc.immutableCharSequence.toString())
                }
                val changes = JsonArray()
                for ((key,pointer) in tracked) {
                    val name = pointer.element?.exportName() ?: continue
                    if (name==key.original) continue
                    changes.add(JsonObject().apply {
                        addProperty("module",key.module)
                        addProperty("kotlin",key.kotlin)
                        addProperty("owner",key.owner)
                        addProperty("from",key.original)
                        addProperty("to",name)
                    })
                }
                JsonObject().apply {
                    addProperty("revision",epoch)
                    add("overlays",data)
                    add("renames",changes)
                    add("declarations",JsonObject().apply {
                        for ((path,text) in drafts) addProperty(path,text)
                    })
                }
            }
            if (epoch != revision.get() || child !== target || awaitingDeclaration) return@launch
            try {
                synchronized(target) {
                    target.outputStream.write((message.toString()+"\n").toByteArray())
                    target.outputStream.flush()
                }
            } catch (e:java.io.IOException) { publish(epoch,null,e.message ?: "Reference worker stopped") }
        }
    }
    fun accept(process:Process, event:JsonObject) {
        val epoch = event["revision"].asLong
        if (process !== child || epoch != revision.get()) return
        event["error"]?.asString?.let { publish(epoch,null,it); return }
        val hashes = mutableMapOf<String,String>()
        val links = linkedSetOf<SourceUse>()
        val parts = linkedSetOf<ExportPart>()
        val returns = mutableListOf<MemberOrigin>().apply { addAll(importedMembers) }
        val navigation = mutableMapOf<Span,List<SourceTarget>>()
        val forwarders = mutableMapOf<String,MutableSet<Pair<String,String>>>()
        val definitions = mutableMapOf<Pair<String,String>,SourceTarget>()
        val problems = mutableMapOf<String,List<String>>()
        for (result in event.getAsJsonArray("results").map { it.asJsonObject }) {
            val module = result["module"].asString
            val sources = modules[module] ?: continue
            val issues = result.getAsJsonArray("problems").map { it.asString }
            if (issues.isNotEmpty()) problems[module] = issues
            for (d in result.getAsJsonArray("documents").map { it.asJsonObject }) {
                val path = d["file"].asString
                if (path in files) hashes[path] = d["digest"].asString
            }
            fun keyOf(d: JsonObject): ExportKey? {
                val source = d["kotlin"].takeUnless { it.isJsonNull }?.asString
                if (source != null && source !in sources) return null
                return ExportKey(module,source,d["owner"].asString,d["name"].asString,d["kind"].asString,
                    d["original"].asString,d["firKey"]?.asString,d["declared"]?.asString ?: d["original"].asString)
            }
            for (value in result.getAsJsonArray("parts") ?: JsonArray()) {
                val d = value.asJsonObject
                parts += ExportPart(keyOf(d) ?: continue, Span(d["file"].asString,d["start"].asInt,d["end"].asInt),
                    DeclarationRole.valueOf(d["role"].asString))
            }
            for (value in result.getAsJsonArray("returns") ?: JsonArray()) {
                val d = value.asJsonObject
                val source = d["source"].asString
                if (source !in hashes) continue
                returns += ProjectedReturn(keyOf(d) ?: continue,source,d["export"].asString,
                    d["projection"].asString,UsageForm.valueOf(d["edit"].asString.uppercase()))
            }
            for (value in result.getAsJsonArray("forwarders") ?: JsonArray()) {
                val d = value.asJsonObject
                val source = d["source"].asString
                if (source in hashes) forwarders.getOrPut(module) { mutableSetOf() }.add(source to d["export"].asString)
            }
            for (d in result.getAsJsonArray("links").map { it.asJsonObject }) {
                val file = d["file"].asString
                if (file !in hashes) continue
                links.add(SourceUse(keyOf(d) ?: continue,file,d["start"].asInt,d["end"].asInt,
                    UsageForm.valueOf(d["edit"].asString.uppercase()),d["projection"]?.asString,
                    d["role"]?.asString?.let(UsageRole::valueOf) ?: UsageRole.REFERENCE))
            }
            for (d in result.getAsJsonArray("navigation").map { it.asJsonObject }) {
                val file = d["file"].asString
                if (file !in hashes) continue
                val source = d["module"].asString
                val name = d["export"].asString
                val member = d["member"]?.asString
                val point = SourceTarget(file,d["offset"].asInt,member)
                if (member==null) definitions[source to name] = point
                else if (source in hashes) returns += ForeignMember(module,source,name,member,point)
            }
        }
        val conflicts = mutableMapOf<dev.evilkt.kmr.type.SymbolId,String>()
        fun complete(projected: Set<String>) {
            val index = ReferenceSnapshot(epoch,hashes,links.toList(),definitions,problems,parts.toList(),conflicts,navigation)
            synchronized(this) {
                if (process !== child || epoch != revision.get() || awaitingDeclaration) return
                projectedFiles = projected
                publish(epoch,index,null)
            }
        }
        if (returns.isEmpty()) return complete(emptySet())
        // Never wait for a K2 read action on the Node response channel.
        val routes = bridges
        val providers = runtimes
        val inputs = modules
        scope.launch(Dispatchers.Default) {
            try {
                val observed = mutableSetOf<String>()
                for ((module, members) in returns.groupBy { it.module }) {
                    val sources = inputs[module].orEmpty().toSet()
                    val names = members.flatMapTo(mutableSetOf()) { listOf(it.function,it.name) }
                    for (path in sources) {
                        if (epoch!=revision.get() || child !== process) return@launch
                        val hit = smartReadAction(project) {
                            val file = project.psi(path) as? KtFile ?: return@smartReadAction null
                            // A caller can receive a projection through a helper declared
                            // in another source file, with no TS import at this site.
                            val text = file.text
                            if (names.none { it in text } && "var " !in text) return@smartReadAction null
                            val facts = ProjectionFacts()
                            val uses = projectedReferences(file,members,routes,providers,forwarders[module].orEmpty(),facts,sources)
                            if (uses.isEmpty() && facts.navigation.isEmpty() && facts.dependencies.isEmpty() && facts.conflicts.isEmpty() &&
                                members.none { it.function in text }) return@smartReadAction null
                            Triple(digest(text),uses,facts)
                        } ?: continue
                        observed.add(path)
                        observed.addAll(hit.third.dependencies)
                        conflicts.putAll(hit.third.conflicts)
                        navigation.putAll(hit.third.navigation)
                        hashes[path] = hit.first
                        links.addAll(hit.second)
                    }
                }
                complete(observed)
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) { publish(epoch,null,e.message ?: "KMR projection query failed") }
        }
    }

    // Decode outside the lock. The final check and publication must be one
    // operation for both failures and results. reset() advances the epoch too.
    @Synchronized fun publish(epoch:Long, result:ReferenceSnapshot?, error:String?) {
        if (child == null || revision.get() != epoch || result != null && result.revision != epoch) return
        snapshot = result
        failure = error
    }

    private fun resolve(key:ExportKey):KtNamedDeclaration? {
        val inputs = key.kotlin?.let { listOf(it) } ?: modules[key.module].orEmpty()
        return inputs.asSequence().mapNotNull { project.psi(it) as? KtFile }.flatMap { file ->
            file.declarations.asSequence().filterIsInstance<KtNamedDeclaration>().filter { it.jsEntry() }.mapNotNull { declaration ->
                when (key.kind) {
                    "property" -> (declaration as? KtClass)?.takeIf { it.exportName()==key.owner }
                        ?.sourceProperties()?.singleOrNull { it.publicJsMember() && it.exportName()==key.name }
                    "class" -> (declaration as? KtClass)?.takeIf { it.exportName()==key.name }
                    "function" -> (declaration as? KtNamedFunction)?.takeIf { it.exportName()==key.name }
                    else -> null
                }
            }
        }.singleOrNull()
    }

    fun generated(target:KtNamedDeclaration):Array<PsiElement>? {
        val path = target.containingFile.virtualFile?.path ?: return null
        val source = bridges[path] ?: return null
        val name = target.name ?: return null
        val data = current
        val resolved = data?.definitions?.get(source to name)
        val results = resolved?.let { listOf(it) } ?: destinations[path to name]
            ?: return if (name=="default") project.psi(source)?.let { arrayOf(it) } else null
        fun locate(point:SourceTarget):PsiElement? {
            val dest = project.psi(point.file) ?: return null
            val known = data?.digests?.get(point.file)
            if (known!=null && digest(dest.text)!=known) return null
            // Earlier CLIs sent offsets into a temporary .d.ts under the
            // source filename. Until the linked TS program is ready, accept
            // only a matching identifier or a unique top-level declaration.
            if (resolved==null && point.identifier==null && point.file==source && name!="default") {
                val token=dest.findElementAt(point.offset)
                if (token?.text==name) return token
                return dest.children.filterIsInstance<PsiNameIdentifierOwner>()
                    .singleOrNull { it.name==name }?.nameIdentifier
            }
            val element=dest.findElementAt(point.offset) ?: return null
            if (point.identifier!=null && element.text!=point.identifier) return null
            return element
        }
        return results.mapNotNull { it.source?.let(::locate) ?: locate(it) }
            .distinctBy { it.containingFile.virtualFile to it.textOffset }.takeIf { it.isNotEmpty() }?.toTypedArray()
    }

    fun goTo(path:String, offset:Int):PsiElement? {
        val data = current ?: return null
        val hit = data.at(path,offset) ?: return null
        val file = project.psi(path) ?: return null
        if (digest(file.text)!=data.digests[path]) return null
        return resolve(hit.key)
    }

    fun memberTargets(file:KtFile, offset:Int):Array<PsiElement>? {
        val data = current ?: return null
        val path = file.virtualFile?.path ?: return null
        val points = data.navigation.entries.singleOrNull { (range,_) ->
            range.path==path && offset in range.start until range.end
        }?.value ?: return null
        if (data.digests[path]!=digest(file.text)) return null
        fun locate(point:SourceTarget):PsiElement? {
            val target = project.psi(point.file) ?: return null
            if (data.digests[point.file]?.let { it!=digest(target.text) }==true) return null
            val name=point.identifier ?: return null
            if (point.offset<0 || !target.text.startsWith(name,point.offset)) return null
            val token = target.findElementAt(point.offset)
            if (token?.textOffset==point.offset && token.text==name) return token
            // A host without the SFC plugin may expose the entire script as
            // one PSI leaf. Retain the checked physical UTF-16 location.
            return TokenTarget(target,point.offset,name)
        }
        return points.mapNotNull { it.source?.let(::locate) ?: locate(it) }
            .distinctBy { it.containingFile.virtualFile to it.textOffset }.takeIf { it.isNotEmpty() }?.toTypedArray()
    }

    // Navigation can follow aliases and fixed JS names. Only editable
    // occurrences of a property whose name follows Kotlin can start a rename.
    fun renameTarget(data:ReferenceSnapshot, hit:SourceUse):KtNamedDeclaration? {
        if (!renameEnabled || data !== current || hit.key.kind!="property" || hit.key.module in data.problems) return null
        if (hit.form!=UsageForm.DIRECT && hit.form!=UsageForm.DESTRUCTURE) return null
        val target = resolve(hit.key) ?: return null
        if (!isExportedProperty(target) || target.annotation("JsName")!=null || !target.isWritable) return null
        if (hit.key.symbol() in data.conflicts) return null
        if (data.kmr.usages(hit.key).any { it.form==UsageForm.UNCERTAIN }) return null
        return target
    }

    fun usages(element:KtNamedDeclaration):List<SourceUse> {
        val data = current ?: return emptyList()
        if (!isExportedProperty(element)) return emptyList()
        val name = element.exportName() ?: return emptyList()
        val keys = data.kmr.keys(name).filter { it.kind=="property" && resolve(it)==element }
        return keys.flatMap(data.kmr::usages)
    }

    fun isExportedProperty(element:KtNamedDeclaration):Boolean {
        if (element !is KtProperty && (element !is KtParameter || !element.hasValOrVar())) return false
        if (element.containingFile.virtualFile?.path !in owners ||
            !element.publicJsMember()) return false
        val owner = element.getParentOfType<KtClass>(true) ?: return false
        return owner.isTopLevel() && owner.jsEntry() && owner.sourceProperties().contains(element)
    }

    fun checkRename(element:KtNamedDeclaration, newName:String) {
        if (element.annotation("JsName")!=null) return
        val data = current ?: throw IncorrectOperationException(failure ?: "kjs is updating JavaScript references. Retry after indexing.")
        val module = owners[element.containingFile.virtualFile?.path]
        data.problems[module]?.firstOrNull()?.let { throw IncorrectOperationException(it) }
        val uses = usages(element)
        if (!renameEnabled && uses.isNotEmpty())
            throw IncorrectOperationException("当前 kjs 插件无法同步重命名 JS、TS 或 Vue 中的引用。请先更新插件。")
        uses.firstOrNull { it.form==UsageForm.UNCERTAIN }?.let {
            throw IncorrectOperationException("Ambiguous origin of '${element.name}' in ${it.file.substringAfterLast('/')}")
        }
        for (key in data.kmr.keys(element.exportName() ?: return)) {
            val problem = data.conflicts[key.symbol()] ?: continue
            if (resolve(key)==element) throw IncorrectOperationException(problem)
        }
        if (!newName.matches(Regex("[\\p{L}_][\\p{L}\\p{N}_]*")) || newName=="constructor")
            throw IncorrectOperationException("Unsupported JavaScript property name: "+newName)
        val owner = element.getParentOfType<KtClass>(true)
        if (owner!=null && (owner.sourceProperties() + owner.declarations.filterIsInstance<KtNamedFunction>())
                .any { it!=element && it.exportName()==newName })
            throw IncorrectOperationException("JavaScript property '"+newName+"' already exists in "+owner.name)
        val documents = mutableMapOf<String,DocumentVersion>()
        for (path in uses.map { it.file }.distinct()) {
            val file = project.psi(path)
            if (file==null || !file.isWritable || digest(file.text)!=data.digests[path])
                throw IncorrectOperationException("Stale or read-only JavaScript reference in "+path)
            documents[path] = DocumentVersion(file.modificationStamp,file.text)
        }
        try {
            for (key in uses.map { it.key }.distinct()) {
                val preview = data.kmr.preview(key,newName,documents) ?: continue
                preview.verify { path -> project.psi(path)?.let { DocumentVersion(it.modificationStamp,it.text) } }
            }
        } catch (e: IllegalArgumentException) {
            throw IncorrectOperationException(e.message ?: "Ambiguous KMR reference")
        } catch (e: IllegalStateException) {
            throw IncorrectOperationException(e.message ?: "Stale KMR reference")
        }
        if (current !== data) throw IncorrectOperationException("kjs references changed. Retry after indexing.")
        for (key in uses.map { it.key }.distinct()) {
            tracked[key.copy(name=key.original)] = SmartPointerManager.getInstance(project).createSmartPsiElementPointer(element)
        }
    }

    fun references(element:KtNamedDeclaration):List<PsiReference> {
        val data = current ?: return emptyList()
        return usages(element).groupBy { it.file }.flatMap { (path,uses) ->
            val file = project.psi(path) ?: return@flatMap emptyList()
            if (digest(file.text)!=data.digests[path]) return@flatMap emptyList()
            val doc = PsiDocumentManager.getInstance(project).getDocument(file) ?: return@flatMap emptyList()
            uses.mapNotNull { use ->
                if (use.form==UsageForm.UNCERTAIN || use.start<0 || use.end>doc.textLength ||
                    doc.charsSequence.substring(use.start,use.end)!=use.key.name) null
                else ForeignReference(file,element,use,doc.createRangeMarker(use.start,use.end),element.annotation("JsName")!=null)
            }
        }
    }
}

private class ForeignReference(
    file:PsiFile, private val declaration:KtNamedDeclaration, private val use:SourceUse,
    private val marker:com.intellij.openapi.editor.RangeMarker, private val fixed:Boolean
) : PsiReferenceBase<PsiFile>(file,TextRange(use.start,use.end)) {
    override fun getRangeInElement() = if (marker.isValid) TextRange(marker.startOffset,marker.endOffset) else super.getRangeInElement()
    override fun resolve():PsiElement = declaration
    override fun handleElementRename(newElementName:String):PsiElement {
        if (fixed) return element
        if (element.project.links()?.renameEnabled!=true) throw IncorrectOperationException("Cross-language rename unavailable")
        val text = use.replacement(newElementName) ?: return element
        val doc = marker.document
        if (!marker.isValid || doc.getText(rangeInElement)!=use.key.name)
            throw IncorrectOperationException("Outdated kjs reference")
        doc.replaceString(marker.startOffset,marker.endOffset,text)
        return element
    }
}

class KjsUsageSearch : QueryExecutor<PsiReference,ReferencesSearch.SearchParameters> {
    override fun execute(query:ReferencesSearch.SearchParameters, consumer:Processor<in PsiReference>):Boolean =
        ReadAction.computeBlocking<Boolean,RuntimeException> {
            val declaration = query.elementToSearch as? KtNamedDeclaration ?: return@computeBlocking true
            val service = declaration.project.links() ?: return@computeBlocking true
            service.references(declaration).all { !query.effectiveSearchScope.contains(it.element.containingFile.virtualFile) || consumer.process(it) }
        }
}

private class TokenTarget(private val file:PsiFile, private val offset:Int, private val identifier:String) : FakePsiElement() {
    override fun getParent() = file
    override fun getContainingFile() = file
    override fun getName() = identifier
    override fun getText() = identifier
    override fun getTextLength() = identifier.length
    override fun getTextOffset() = offset
    override fun getTextRange() = TextRange(offset,offset+identifier.length)
    override fun isValid() = file.isValid && file.text.startsWith(identifier,offset)
    override fun isWritable() = false
    override fun canNavigate() = isValid
    override fun canNavigateToSource() = canNavigate()
    override fun navigate(requestFocus:Boolean) {
        if (isValid) OpenFileDescriptor(project,file.virtualFile,offset).navigate(requestFocus)
    }
}

class KjsNavigation : GotoDeclarationHandler {
    override fun getGotoDeclarationTargets(sourceElement:PsiElement?, offset:Int, editor:Editor):Array<PsiElement>? {
        val file = sourceElement?.containingFile ?: return null
        val links = file.project.links() ?: return null
        if (file is KtFile) {
            file.virtualFile?.path?.let { links.goTo(it,offset) }?.let { return arrayOf(it) }
            links.memberTargets(file,offset)?.let { return it }
            file.project.getServiceIfCreated(ProjectSync::class.java)?.projections?.origin(sourceElement)?.let { return arrayOf(it) }
            if (!links.hasImports(file)) return null
            val name = sourceElement.getParentOfType<KtNameReferenceExpression>(false) ?: return null
            val declaration = name.mainReference.resolve() as? KtNamedDeclaration ?: return null
            return links.generated(declaration)
        }
        return links.goTo(file.virtualFile?.path ?: return null,offset)?.let { arrayOf(it) }
    }
}

// Run alongside the Kotlin processor. Kotlin owns the declaration, the native
// usages, the preview and the single undo command.
class KjsRenameGuard : RenamePsiElementProcessor() {
    override fun canProcessElement(element:PsiElement) =
        element is KtNamedDeclaration && element.project.links()?.isExportedProperty(element)==true
    override fun prepareRenaming(element:PsiElement,newName:String,allRenames:MutableMap<PsiElement,String>) {
        try {
            element.project.links()?.checkRename(element as KtNamedDeclaration,newName)
        } catch (e: IncorrectOperationException) {
            // prepareRenaming runs before the platform's rename error handler.
            if (ApplicationManager.getApplication().isHeadlessEnvironment) throw e
            RenameUtil.showErrorMessage(e,element,element.project)
            throw ProcessCanceledException(e)
        }
    }
}
