@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class,
    org.jetbrains.kotlin.analysis.api.KaSpiExtensionPoint::class,
    org.jetbrains.kotlin.analysis.api.KaPlatformInterface::class)

package dev.kjs.query

import com.google.gson.JsonObject
import com.intellij.codeInsight.daemon.DaemonCodeAnalyzer
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.lang.annotation.*
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.smartReadAction
import com.intellij.openapi.application.writeAction
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.PsiElement
import com.intellij.psi.search.GlobalSearchScope
import com.intellij.psi.util.PsiTreeUtil
import kotlinx.coroutines.*
import org.jetbrains.kotlin.analysis.api.KaSession
import org.jetbrains.kotlin.analysis.api.platform.analysisMessageBus
import org.jetbrains.kotlin.analysis.api.platform.modification.*
import org.jetbrains.kotlin.analysis.api.projectStructure.KaModule
import org.jetbrains.kotlin.analysis.api.projectStructure.KaSourceModule
import org.jetbrains.kotlin.analysis.api.resolve.extensions.*
import org.jetbrains.kotlin.name.*
import org.jetbrains.kotlin.psi.*
import java.util.concurrent.atomic.AtomicLong

private fun JsonObject.strings(key:String)=getAsJsonArray(key).map { it.asString }
internal data class EditorIssue(val code:String,val message:String,val target:EditorAnchor,val warning:Boolean)
internal data class EditorSnapshot(val module:KaSourceModule,val files:List<EditorFile>,val hidden:Set<String>,
    val issues:List<EditorIssue>,val links:Map<EditorAnchor,EditorAnchor>)

internal class EditorFile(val info:JsonObject,private val anchors:List<EditorAnchor>):KaResolveExtensionFile() {
    override fun getFileName()=info["file"].asString
    override fun getFilePackageName()=FqName(info["package"].asString)
    override fun getTopLevelClassifierNames()=info.strings("classifiers").map(Name::identifier).toSet()
    override fun getTopLevelCallableNames()=info.strings("callables").map(Name::identifier).toSet()
    override fun buildFileText()=info["source"].asString
    override fun createNavigationTargetsProvider()=object:KaResolveExtensionNavigationTargetsProvider() {
        override fun KaSession.getNavigationTargets(element:KtElement):Collection<PsiElement> {
            val decl=PsiTreeUtil.getParentOfType(element,KtNamedDeclaration::class.java,false)
            val origins=info.getAsJsonObject("origins")
            val owner=decl?.let { PsiTreeUtil.getParentOfType(it,KtClassOrObject::class.java)?.name }
            val target=decl?.name?.let { name -> owner?.let { origins?.get("$it.$name") } ?: origins?.get(name) }
                ?: info["owner"]
            return listOfNotNull(anchors.getOrNull(target.asInt)?.element)
        }
    }
}

class EditorResolveProvider:KaResolveExtensionProvider() {
    override fun provideExtensionsFor(module:KaModule):List<KaResolveExtension> {
        val sync=module.project.getServiceIfCreated(ProjectSync::class.java) ?: return emptyList()
        val state=sync.projections.snapshots.values.firstOrNull { it.module==module } ?: return emptyList()
        return listOf(object:KaResolveExtension() {
            override fun getKtFiles()=state.files
            override fun getContainedPackages()=state.files.map { it.getFilePackageName() }.toSet()
            override fun getShadowedScope()=object:GlobalSearchScope(module.project) {
                override fun contains(file:VirtualFile)=file.path in state.hidden
                override fun isSearchInModuleContent(aModule:com.intellij.openapi.module.Module)=true
                override fun isSearchInLibraries()=false
            }
        })
    }
}

class EditorRuleAnnotator:Annotator {
    override fun annotate(element:PsiElement,holder:AnnotationHolder) {
        if (element !is KtFile) return
        val service=element.project.getServiceIfCreated(ProjectSync::class.java)?.projections ?: return
        for (issue in service.issues()) {
            val anchor=issue.target.element ?: continue
            if (anchor.containingFile!==element) continue
            val level=if (issue.warning) HighlightSeverity.WARNING else HighlightSeverity.ERROR
            holder.newAnnotation(level,"${issue.code}: ${issue.message}").range(anchor).create()
        }
    }
}

// One immutable projection per active module. Resolve extension callbacks
// never run project code, perform I/O, or start another analysis session.
internal class EditorProjections(private val project:Project,private val scope:CoroutineScope) {
    private class Owner(val process:Process,val spec:EditorSpec) {
        var job:Job?=null
        @Volatile var revision=0L
        @Volatile var applied=0L
        @Volatile var pending:EditorRequest?=null
    }
    private val clock=AtomicLong()
    @Volatile private var owners=emptyMap<String,Owner>()
    @Volatile var snapshots=emptyMap<String,EditorSnapshot>()
        private set
    @Volatile var failure:String?=null
        private set
    @Volatile var published=0L
        private set

    private fun current(name:String)=owners[name]?.let { it.revision==it.applied }==true
    fun issues()=snapshots.filterKeys(::current).values.flatMap { it.issues }
    fun origin(element:PsiElement):PsiElement? {
        val name=PsiTreeUtil.getParentOfType(element,KtValueArgumentName::class.java,false)?.referenceExpression ?: return null
        return snapshots.filterKeys(::current).values.asSequence().flatMap { it.links.entries }.firstOrNull {
            it.key.element==name
        }?.value?.element
    }

    @Synchronized fun clear() {
        owners.values.forEach { it.job?.cancel() }
        owners=emptyMap()
        snapshots=emptyMap()
        failure=null
    }
    @Synchronized fun install(process:Process,records:List<JsonObject>) {
        clear()
        owners=records.mapNotNull { record->
            val rules=record.getAsJsonObject("editor") ?: return@mapNotNull null
            val spec=EditorSpec(record["module"].asString,record.strings("files"),record["generated"].asString,
                rules.strings("annotations").toSet(),rules.strings("callAnnotations").toSet())
            spec.module to Owner(process,spec)
        }.toMap()
        owners.values.forEach { schedule(it,0) }
    }
    @Synchronized fun edited(path:String) {
        owners.values.filter { path in it.spec.files }.forEach { schedule(it,120) }
    }
    private fun schedule(owner:Owner,wait:Long) {
        val epoch=clock.incrementAndGet()
        owner.revision=epoch
        owner.job?.cancel()
        owner.job=scope.launch(Dispatchers.IO) {
            try {
                delay(wait)
                val request=smartReadAction(project) { editorRequest(project,owner.spec) } ?: return@launch
                if (epoch!=owner.revision || !TrustedProjects.isProjectTrusted(project)) return@launch
                owner.pending=request
                val message=JsonObject().apply {
                    addProperty("event","editor")
                    addProperty("revision",epoch)
                    addProperty("module",owner.spec.module)
                    add("snapshot",request.snapshot)
                }
                synchronized(owner.process) {
                    owner.process.outputStream.write((message.toString()+"\n").toByteArray())
                    owner.process.outputStream.flush()
                }
            } catch (e:CancellationException) { throw e }
            catch(e:Exception) { failed(owner,epoch,e) }
        }
    }
    private fun failed(owner:Owner,epoch:Long,e:Exception) {
        if (owner.revision!=epoch || owners[owner.spec.module]!==owner) return
        failure=e.message ?: e.toString()
        logger<EditorProjections>().warn("kjs editor projection failed",e)
    }
    suspend fun accept(process:Process,event:JsonObject) {
        val name=event["module"].asString
        val owner=owners[name] ?: return
        val epoch=event["revision"].asLong
        if (owner.process!==process || epoch!=owner.revision) return
        val request=owner.pending ?: return
        try {
            event["error"]?.let { error(it.asString) }
            val files=event.getAsJsonArray("files").map { EditorFile(it.asJsonObject,request.anchors) }
            val previous=snapshots[name]
            val hidden=previous?.hidden.orEmpty()+files.map { f->
                val pkg=f.getFilePackageName().asString().replace('.','/')
                listOf(owner.spec.generated,"components",pkg,f.getFileName()).filter { it.isNotEmpty() }.joinToString("/")
            }
            val diagnostics=event.getAsJsonArray("diagnostics").map { it.asJsonObject }.map {
                EditorIssue(it["code"].asString,it["message"].asString,request.anchors[it["anchor"].asInt],it["severity"]?.asString=="WARNING")
            }
            val links=event.getAsJsonArray("links").associate {
                request.anchors[it.asJsonObject["from"].asInt] to request.anchors[it.asJsonObject["to"].asInt]
            }
            val module=request.module
            val next=EditorSnapshot(module,files,hidden,diagnostics,links)
            withContext(Dispatchers.EDT) {
                writeAction {
                    if (project.isDisposed || owners[name]!==owner || owner.revision!=epoch) return@writeAction
                    val update=previous?.files?.map { it.info }!=files.map { it.info } || previous.module!=module
                    val bus=project.analysisMessageBus.syncPublisher(KotlinModificationEvent.TOPIC)
                    if (update) bus.onModification(KotlinModuleStateModificationEvent(module,KotlinModuleStateModificationKind.UPDATE))
                    event.getAsJsonArray("projected")?.let { providers ->
                        val values=providers.associate { record ->
                            val provider=record.asJsonObject
                            provider["plugin"].asString to provider.getAsJsonArray("values").map { v ->
                                val item=v.asJsonObject
                                val origin=request.anchors[item["owner"].asInt]
                                LiveValue(checkNotNull(origin.virtualFile).path,item["name"].asString,item["declaration"].asString)
                            }
                        }
                        project.getService(ProjectSync::class.java).live.projectValues(process,name,values)
                    }
                    snapshots=snapshots+(name to next)
                    if (update) bus.onModification(KotlinModuleOutOfBlockModificationEvent(module))
                    failure=null
                    owner.applied=epoch
                    published=epoch
                }
                if (!project.isDisposed) DaemonCodeAnalyzer.getInstance(project).restart(this@EditorProjections)
            }
        } catch(e:CancellationException) { throw e }
        catch(e:Exception) { failed(owner,epoch,e) }
    }
}
