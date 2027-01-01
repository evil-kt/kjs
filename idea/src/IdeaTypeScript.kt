package dev.kjs.query

import com.intellij.javascript.nodejs.interpreter.NodeJsInterpreterManager
import com.intellij.javascript.nodejs.interpreter.local.NodeJsLocalInterpreter
import com.intellij.lang.typescript.compiler.TypeScriptCompilerService
import com.intellij.lang.javascript.TypeScriptFileType
import com.intellij.lang.javascript.psi.JSFunction
import com.intellij.psi.PsiErrorElement
import com.intellij.psi.PsiFileFactory
import com.intellij.psi.util.PsiTreeUtil
import com.intellij.lang.typescript.compiler.TypeScriptServiceHolder
import com.intellij.lang.typescript.compiler.languageService.TypeScriptMessageBus
import com.intellij.lang.typescript.compiler.languageService.TypeScriptServerServiceImpl
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.readAction
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VirtualFile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

// TS 6 on IntelliJ Platform 263. Updating PSI alone leaves the language
// service reading disk. Register each dependent declaration once, then
// include the changed documents in the normal versioned update request.
internal class IdeaTypeScript(private val project: Project) : TypeScriptHost, Disposable {
    override fun localNode(): String? =
        (NodeJsInterpreterManager.getInstance(project).interpreter as? NodeJsLocalInterpreter)
            ?.takeIf { it.isValid }?.interpreterSystemDependentPath

    private data class Registration(val service:TypeScriptCompilerService,val session:Long?)
    private val opened = mutableMapOf<VirtualFile,Registration>()

    init {
        // The TS process can be replaced without replacing ProjectSync or
        // editing Kotlin. Its new session knows only the declarations on disk.
        TypeScriptMessageBus.get(project).addListener({
            project.getServiceIfCreated(ProjectSync::class.java)?.live?.serviceChanged()
        },this)
    }

    override fun dispose() {}

    override fun needsRegistration(view: LiveView): Boolean {
        val registration = opened[view.file] ?: return true
        val service = registration.service as? TypeScriptServerServiceImpl ?: return false
        return registration.session != service.currentSessionId || !service.isServiceCreated() ||
            service.getDocumentTextMatchingTextAtServer(view.file)?.toString()!=view.text
    }

    // Use the bundled TypeScript grammar, including generic/mapped types,
    // without contacting a worker or parsing a signature with regexes.
    override fun exportSignature(name: String, signature: String, count: Int, rest: Int, suspending: Boolean): String {
        fun invalid(): Nothing = throw PendingExport("Invalid @JsSignature for $name")
        if (signature.length !in 1..16384) invalid()
        val source = "export declare function "+name+signature.trim()
        val file = PsiFileFactory.getInstance(project).createFileFromText(
            "kjs.d.ts",TypeScriptFileType,source,0L,false)
        val fn = PsiTreeUtil.findChildOfType(file,JSFunction::class.java) ?: invalid()
        val result = fn.returnTypeElement ?: invalid()
        val params = fn.parameters
        if (fn.name!=name || fn.block!=null || params.size!=count ||
            params.any { it.text.startsWith("this:") } ||
            params.indexOfFirst { it.isRest }.let { it>=0 && it!=rest } ||
            PsiTreeUtil.findChildOfType(file,PsiErrorElement::class.java)!=null ||
            source.substring(result.textRange.endOffset).trim() !in setOf("",";")) invalid()
        val payload = if (suspending) "Promise<Awaited<"+result.text+">>" else result.text
        return source.take(result.textRange.startOffset)+payload+";"
    }

    override suspend fun update(views: List<LiveView>, consumers: Set<String>) {
        if (views.isEmpty()) return
        val consumer = readAction {
            // Use the open consumer's service and update context. Taking an
            // arbitrary import first can select the wrong tsconfig or leave
            // the in-memory TS document behind the Kotlin draft.
            val editors = FileEditorManager.getInstance(project)
            val open = (editors.selectedFiles.asSequence()+editors.openFiles.asSequence()).filter { it.path in consumers }
            (open + consumers.asSequence().mapNotNull { LocalFileSystem.getInstance().findFileByPath(it) })
                .firstOrNull { it.extension in setOf("ts","mts","js","tsx","mjs","jsx","cts","cjs") }
                ?: views.first().file
        }
        val service = readAction { TypeScriptServiceHolder.getCompilerServiceForFile(project,consumer) }
            ?: throw PendingExport("TypeScript 6 service is unavailable")
        val context = readAction {
            val editorState = service.createUpdateContext(consumer)
            editorState.copy(
                unsavedContents = editorState.unsavedContents + views.associate { it.file to it.document },
                timestamps = editorState.timestamps + views.associate { it.file to it.document.modificationStamp }
            )
        }
        if (!service.isServiceCreated()) service.updateSuspending(context)
        val registration = Registration(service,(service as? TypeScriptServerServiceImpl)?.currentSessionId)
        for (view in views) {
            if (opened[view.file] != registration) {
                withContext(Dispatchers.IO) { service.openEditor(view.file) }
                opened[view.file] = registration
            }
        }
        service.updateSuspending(context)
    }

    override suspend fun release(views: List<LiveView>) {
        for (view in views) {
            val service = opened.remove(view.file)?.service ?: continue
            if (!project.isDisposed && view.file.isValid &&
                !readAction { FileEditorManager.getInstance(project).isFileOpen(view.file) })
                withContext(Dispatchers.IO) { service.closeLastEditor(view.file) }
        }
    }
}
