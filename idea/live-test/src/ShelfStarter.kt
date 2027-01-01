package dev.kjs.query

import com.intellij.codeInsight.completion.*
import com.intellij.codeInsight.navigation.actions.GotoDeclarationAction
import com.intellij.codeInsight.daemon.impl.DaemonCodeAnalyzerImpl
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.ide.impl.OpenProjectTask
import com.intellij.ide.impl.ProjectUtil
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.lang.typescript.compiler.TypeScriptServiceHolder
import com.intellij.lang.typescript.compiler.languageService.TypeScriptServerServiceImpl
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.ModernApplicationStarter
import com.intellij.openapi.application.readAction
import com.intellij.openapi.application.smartReadAction
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.components.service
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.project.DumbService
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.util.registry.Registry
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.*
import kotlinx.coroutines.*
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.system.exitProcess

// Only the completion process's UI is simulated. Candidates are supplied
// by the installed TypeScript contributors. Diagnostics come from the real
// IDEA TypeScript service for the open TS editor, not a separate tsc process.
private fun candidates(file:PsiFile, editor:Editor, offset:Int): Set<String> {
    val parameters = editorParameters(file,editor,offset)
    val names = sortedSetOf<String>()
    CompletionService.getCompletionService().getVariantsFromContributors(parameters,null) {
        names.add(it.lookupElement.lookupString)
    }
    return names
}

class ShelfStarter : ModernApplicationStarter() {
    override suspend fun start(args:List<String>) {
        try {
            val root = File(args.last()).canonicalFile
            check(root.name=="shelf-live" && !root.resolve(".kjs").exists() && !root.resolve(".idea").exists())
            val project = checkNotNull(ProjectUtil.openOrImportAsync(root.resolve("kotlin.json").toPath(),OpenProjectTask {}))
            check(TrustedProjects.isProjectTrusted(project))
            val sync = project.service<ProjectSync>()
            val live = sync.live
            val path = root.resolve("src/Book.kt")
            val consumer = root.resolve("src/probe.ts")
            val original = path.readText()
            val originalTS = consumer.readText()
            val pm = PsiDocumentManager.getInstance(project)
            val fm = FileDocumentManager.getInstance()
            val fs = LocalFileSystem.getInstance()
            withTimeout(90000) {
                while (!live.hasSource(path.path) || sync.declarations==null || sync.references.current==null) {
                    check(sync.failure==null && live.failure==null && sync.references.failure==null) {
                        "Model: "+sync.failure+", live: "+live.failure+", references: "+sync.references.failure
                    }
                    delay(100)
                }
            }
            val initial = sync.client
            withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
            val kotlin = checkNotNull(fs.refreshAndFindFileByIoFile(path))
            val input = checkNotNull(fs.refreshAndFindFileByIoFile(consumer))
            val doc = readAction { checkNotNull(fm.getDocument(kotlin)) }
            val added=original.replace("val caption:", "val edition get() = title.uppercase()\n    val caption:")
            val changed=added.replace("= title.uppercase()","= title.length")
            val function=original+"\nfun latestEdition(book: Book) = book.title\n"
            val coldEdit=System.getenv("KJS_LIVE_MODULE")=="1"
            if (coldEdit) {
                val before=live.published
                check(!TypeScriptServiceHolder.hasAnyCreatedServices(project)) { "TS already started during import" }
                withContext(Dispatchers.EDT) { WriteCommandAction.runWriteCommandAction(project) { doc.setText(added) } }
                withTimeout(12000) {
                    while (live.completed!=live.requested) {
                        check(live.failure==null) { live.failure.orEmpty() }
                        delay(10)
                    }
                }
                check(live.published==before && !TypeScriptServiceHolder.hasAnyCreatedServices(project)) {
                    "A Kotlin draft started TS without an open consumer"
                }
                println("[live] declaration prepared without starting TS")
            }
            val file = readAction { checkNotNull(PsiManager.getInstance(project).findFile(input)) }
            val editor = withContext(Dispatchers.EDT) {
                checkNotNull(FileEditorManager.getInstance(project).openTextEditor(OpenFileDescriptor(project,input),true))
            }
            val ts = readAction { checkNotNull(TypeScriptServiceHolder.getCompilerServiceForFile(project,input)) }
            println("[live] TS geterr delay="+Registry.intValue("typescript.service.geterr.delayMs")+" ms")
            val dir = root.resolve(".kjs-idea")
            fun emitted() = dir.walkTopDown().filter { it.isFile && (it.name.endsWith(".d.mts") || it.name.endsWith(".d.kt.ts")) }
                .associate { it.path to (it.lastModified() to it.readText()) }
            val disk = emitted()
            val model = dir.resolve(".generated-by-kjs").readText()
            println("[live] "+ts.javaClass.name+" declarations="+disk.keys.map { File(it).name })
            suspend fun complete(name:String):Set<String> {
                val offset = readAction { editor.document.text.indexOf("$name.") }.also { check(it>=0) } + name.length+1
                withContext(Dispatchers.EDT) { editor.caretModel.moveToOffset(offset) }
                return smartReadAction(project) { candidates(file,editor,offset) }
            }
            suspend fun errors():List<String> = withContext(Dispatchers.IO) {
                checkNotNull(readAction { ts.highlight(file) }?.get(15,TimeUnit.SECONDS))
                    .map { it.description }.filter { it.startsWith("TS") }
            }
            // IntelliJ may finish a geterr that was queued for the prior
            // revision. Include all attempts in end-to-end measurements.
            suspend fun diagnostics(label:String, expected:(List<String>)->Boolean):List<String> {
                var result = errors()
                var tries = 1
                while (!expected(result) && tries<5) {
                    println("[live] $label pending diagnostic, attempt $tries: "+result.map { it.substringBefore(':') })
                    delay(20)
                    result = errors()
                    tries++
                }
                check(expected(result)) { "$label: $result" }
                return result
            }
            suspend fun edit(text:String, commit:Boolean=true) = withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
                if (commit) pm.commitDocument(doc)
            }
            suspend fun awaitUpdate() {
                withTimeout(16000) {
                    while (live.completed!=live.requested) {
                        check(sync.failure==null && live.failure==null) { "Update: "+sync.failure+" / "+live.failure }
                        delay(2)
                    }
                }
            }
            fun ms(time:Long)=(System.nanoTime()-time)/1_000_000
            suspend fun verify(label:String,text:String,field:String="absent",func:String="absent",inferred:Boolean=false) {
                val time=System.nanoTime()
                if (label!="initial") { edit(text,commit=false); awaitUpdate() }
                val ready=ms(time)
                val focus=if (label.startsWith("function")) "fromModule" else "fromFile"
                val firstErrors = if (label=="initial" && coldEdit && System.getenv("KJS_LIVE_DIAGNOSTICS_FIRST")=="1") {
                    println("[live] requesting diagnostics before completion")
                    errors()
                } else null
                val first=complete(focus)
                val listed=ms(time)
                val mismatches = 1+listOf(field,func).count { it=="number" }+if (inferred) 2 else 0
                fun matches(d:List<String>) =
                    d.any { it.startsWith("TS2339") && "'edition'" in it } == (field=="absent") &&
                    d.any { it.startsWith("TS2339") && "'latestEdition'" in it } == (func=="absent") &&
                    d.count { it.startsWith("TS2322") }==mismatches &&
                    d.count { it.startsWith("TS2345") }==if (func=="argument") 1 else 0
                val diagnostic=if (coldEdit && label=="initial") (firstErrors ?: errors()).also {
                    check(matches(it)) { "Stale first diagnostics: $it" }
                } else diagnostics(label,::matches)
                val checked=ms(time)
                val fields=if (focus=="fromFile") first else complete("fromFile")
                val virtual=complete("fromVirtual")
                val functions=if (focus=="fromModule") first else complete("fromModule")
                println("[live] $label ready=$ready completion=$listed diagnostics=$checked files="+
                    live.lastAnalyzed.map { File(it).name }+" exports="+live.lastExports+" $fields $functions "+
                    diagnostic.map { it.substringBefore(':') })
                check(fields==virtual && fields.containsAll(listOf("title","pages","code","caption"))) {
                    "$label: fromFile=$fields, fromVirtual=$virtual"
                }
                check("edition" in fields == (field!="absent")) { "$label: expected edition=$field, received $fields" }
                check("latestEdition" in functions == (func!="absent"))
                if (label=="field-add" || label=="field-change" || label=="function-add" || label=="function-change") {
                    check(live.lastAnalyzed==setOf(path.path)) { live.lastAnalyzed }
                    check(live.lastExports==1)
                }
                if (inferred) check(live.lastAnalyzed.map { File(it).name }.toSet()==setOf("Book.kt","Summary.kt"))
                withTimeout(8000) {
                    while (sync.references.current==null) {
                        check(sync.references.failure==null) { sync.references.failure.orEmpty() }
                        delay(15)
                    }
                }
                val snapshot = checkNotNull(sync.references.current)
                val uses = snapshot.uses.filter { it.file==consumer.path }
                check(uses.any { it.key.owner=="Book" && it.key.name=="edition" }==(field!="absent")) { uses }
                check(uses.any { it.key.kind=="function" && it.key.name=="latestEdition" }==(func!="absent")) { uses }
                check(path.readText()==original && consumer.readText()==originalTS && emitted()==disk)
                check(dir.resolve(".generated-by-kjs").readText()==model && sync.client===initial)
                check(!root.resolve(".kjs/dev").exists())
                check(fm.unsavedDocuments.none { fm.getFile(it)?.path in disk.keys })
            }
            if (coldEdit) {
                verify("initial",added,"string")
                verify("clear-first-edit",original)
            } else verify("initial",original)

            // An IDE restart of the TypeScript process loses protocol-only
            // documents. No further Kotlin edit should be needed to recover.
            suspend fun verifyServiceRestart() {
                if (!coldEdit) return
                val service=ts as TypeScriptServerServiceImpl
                edit(added)
                awaitUpdate()
                val previous=checkNotNull(service.currentSessionId)
                val published=live.published
                val revision=live.requested
                service.restart()
                withTimeout(15000) {
                    while (service.currentSessionId==null || service.currentSessionId==previous || live.published==published) {
                        check(live.failure==null) { live.failure.orEmpty() }
                        delay(10)
                    }
                }
                val fields=complete("fromFile")
                check("edition" in fields && live.requested==revision) { "Restart lost the draft: $fields" }
                val issues=errors()
                check(issues.none { "'edition'" in it } && issues.any { it.startsWith("TS2322") }) { issues }
                check(path.readText()==original && emitted()==disk)
                println("[live] fresh TS session received the unchanged Kotlin draft")
                edit(original)
                awaitUpdate()
            }

            suspend fun verifyAutomaticMarkup() {
                if (System.getenv("KJS_LIVE_MARKUP")=="1") {
                    // Read the editor markup without asking the TS service for
                    // diagnostics. This also catches stale automatic highlighting.
                    val fieldLine=originalTS.lines().indexOfFirst { it.startsWith("export const field:") }
                    val functionLine=originalTS.lines().indexOfFirst { it.startsWith("export const call:") }
                    val controlLine=originalTS.lines().indexOfFirst { it.startsWith("export const control:") }
                    suspend fun automatic(label:String,text:String,round:Int) {
                        val start=System.nanoTime()
                        if (label!="initial") edit(text,commit=false)
                        val functionEdit=label.startsWith("function-")
                        val target=if (functionEdit) functionLine else fieldLine
                        val name=if (functionEdit) "latestEdition" else "edition"
                        withTimeout(8000) {
                            while (true) {
                                val markers=readAction {
                                    DaemonCodeAnalyzerImpl.getHighlights(editor.document,HighlightSeverity.ERROR,project)
                                        .associate { editor.document.getLineNumber(it.startOffset) to it.description.orEmpty() }
                                }
                                val current=markers[target].orEmpty()
                                if (markers[controlLine]?.contains("TS2322")==true && (when {
                                    label.endsWith("-add") -> current.isEmpty()
                                    label.endsWith("-change") -> "TS2322" in current
                                    else -> "TS2339" in current && name in current
                                })) {
                                    println("[live] automatic $label $round "+ms(start)+" ms")
                                    break
                                }
                                delay(25)
                            }
                        }
                        awaitUpdate()
                    }
                    automatic("initial",original,0)
                    val markerRounds=System.getenv("KJS_LIVE_MARKUP_ROUNDS")?.toIntOrNull()?.coerceIn(1,10) ?: 1
                    for (round in 0..markerRounds) {
                        automatic("field-add",added,round)
                        automatic("field-change",changed,round)
                        automatic("field-delete",original,round)
                        automatic("function-add",function,round)
                        automatic("function-change",function.replace(" = book.title"," = book.title.length"),round)
                        automatic("function-delete",original,round)
                    }
                }
            }

            suspend fun verifyEdits() {
                suspend fun goTo(name:String) = withContext(Dispatchers.EDT) {
                    val offset = originalTS.indexOf(".$name").also { check(it>=0) } + 1
                    val targets = GotoDeclarationAction.findAllTargetElements(project,editor,offset).orEmpty()
                    check(targets.any { it.containingFile.virtualFile==kotlin &&
                        (it as? PsiNamedElement)?.name==name }) { "$name resolved to "+targets.toList() }
                    check(name !in path.readText())
                    println("[live] TS to unsaved Book.kt: $name")
                }
                verify("field-add",added,"string")
                goTo("edition")
                verify("field-change",changed,"number")
                verify("field-delete",original)
                verify("function-add",function,func="string")
                goTo("latestEdition")
                verify("function-change",function.replace(" = book.title"," = book.title.length"),func="number")
                verify("function-argument",function.replace("book: Book) = book.title","index: Int) = index.toString()"),func="argument")
                verify("function-delete",original)
                verify("cross-file",original.replace("val caption: String get() = decorate(title)", "val caption get() = pages"),inferred=true)
                verify("restored",original)
            }

            suspend fun verifyCoroutineEdits() {
                val functions = original + """

                    fun latestTitle(): String = current().title
                    suspend fun loadRow() = previewBook().await()
                    suspend fun <T> later(value:T):T = value
                    suspend fun withBook(handler: suspend (Book)->String) = handler(current())
                    @dev.kjs.JsSignature("<T>(rank:T): {readonly rank:T}")
                    suspend fun liveBadge(rank:dynamic):dev.kjs.jsinfer = js("({rank:rank})")
                """.trimIndent()+"\n"
                val client = originalTS + """

                    async function useAsync() {
                        const title: string = fromModule.latestTitle()
                        const text: string = await allBooks.latestTitle()
                        const row = await fromModule.loadRow()
                        const name: string = row.title
                        row.id = 3
                        row.email
                        const wrong = fromModule.loadRow().title
                        const n: Promise<number> = fromModule.later(Promise.resolve(2))
                        const badge = await fromModule.liveBadge({stars:3})
                        const stars: number = badge.rank.stars
                        badge.rank.missingBadge
                        const l: string = await allBooks.withBook(async book => book.title)
                        await allBooks.withBook(book => book.title)
                    }
                """.trimIndent()+"\n"
                suspend fun editTS(text: String) = withContext(Dispatchers.EDT) {
                    WriteCommandAction.runWriteCommandAction(project) { editor.document.setText(text) }
                    pm.commitDocument(editor.document)
                }
                suspend fun checkState(label:String, suspended:Boolean, changed:Boolean=false) {
                    awaitUpdate()
                    val names=complete("fromModule")
                    check(names.containsAll(listOf("loadRow","latestTitle","later","withBook","liveBadge"))) { "$names ${live.failure}" }
                    val fields=complete("row")
                    check("id" in fields && ("isbn" in fields)==changed && ("title" in fields)!=changed) { fields }
                    diagnostics(label) { ds ->
                        ds.none { it.contains("'loadRow'") || it.contains("'withBook'") || it.contains("'latestTitle'") } &&
                        ds.any { it.startsWith("TS2540") && "'id'" in it } &&
                        ds.any { it.startsWith("TS2339") && "'email'" in it } &&
                        ds.any { it.startsWith("TS2339") && "'missingBadge'" in it && "stars" in it } &&
                        ds.any { it.startsWith("TS2339") && "'title'" in it && "number'" in it }==changed &&
                        ds.any { it.startsWith("TS2339") && "'title'" in it && "Promise" in it } &&
                        ds.count { it.startsWith("TS2322") && "Promise<string>" in it && "to type 'string'" in it }==(if (suspended) 1 else 0)
                    }
                }
                edit(functions)
                awaitUpdate()
                editTS(client)
                checkState("sync-to-async",false)
                val start=System.nanoTime()
                edit(functions.replace("fun latestTitle()","suspend fun latestTitle()"),false)
                checkState("suspend-added",true)
                println("[live] suspend added to TS diagnostic=${ms(start)}ms analyzed=${live.lastAnalyzed.size}")
                edit(functions.replace("previewBook().await()","otherBook().await()")
                    .replace("handler: suspend (Book)->String) = handler(current())",
                        "handler: suspend (Int)->String) = handler(1)"))
                checkState("suspend-result-and-parameter",false,true)
                edit(functions)
                checkState("suspend-removed",false)
                editTS(originalTS)
                edit(original)
                awaitUpdate()
                check("latestTitle" !in complete("fromModule") && emitted()==disk && path.readText()==original)
                println("[live] coroutine exports, generic resolution, projected fields and undo passed")
            }

            suspend fun verifyNativeEdits() {
                val writable = original + """

                    fun draftCount() = bridge.wrap(bridge.wrap(1))
                    class State(val count: bridge.Handle<Int>)
                    fun draftState() = bridge.deep(State(draftCount()))
                """.trimIndent()+"\n"
                val usage = originalTS + """

                    const reference = fromModule.draftCount()
                    const good: number = reference.value
                    const bad: string = reference.value
                    reference.value = 3
                    const nativeField: number = fromModule.draftState().count
                    fromModule.draftState().count.value
                """.trimIndent()+"\n"
                suspend fun update(text:String) = withContext(Dispatchers.EDT) {
                    WriteCommandAction.runWriteCommandAction(project) { editor.document.setText(text) }
                    pm.commitDocument(editor.document)
                }
                try {
                    edit(writable)
                    awaitUpdate()
                    check("draftCount" in complete("fromModule")) { live.failure.orEmpty() }
                    update(usage)
                    check("value" in complete("reference"))
                    diagnostics("native reference") { ds ->
                        ds.any { (it.startsWith("TS2339") || it.startsWith("TS2551")) && "'value'" in it && "'number'" in it } &&
                            ds.count { it.startsWith("TS2322") } == 2 &&
                            ds.none { "TS2540" in it || "TS2395" in it || "draftCount" in it || "draftState" in it }
                    }
                    withContext(Dispatchers.EDT) {
                        val offset = usage.indexOf(".draftCount()") + 1
                        val targets = GotoDeclarationAction.findAllTargetElements(project,editor,offset).orEmpty()
                        check(targets.any { it.containingFile.virtualFile==kotlin &&
                            (it as? PsiNamedElement)?.name=="draftCount" }) { targets.toList() }
                        check("draftCount" !in path.readText())
                    }
                    edit(writable.replace("bridge.deep(","bridge.shallow("))
                    awaitUpdate()
                    diagnostics("native shallow") { ds ->
                        ds.any { it.startsWith("TS2322") && "Ref<" in it } &&
                            ds.none { "'value' does not exist" in it }
                    }
                    edit(writable.replace("bridge.wrap(bridge.wrap(1))","bridge.readHandle(1)")
                        .replace("State(draftCount())","State(bridge.wrap(1))"))
                    awaitUpdate()
                    diagnostics("native readonly") { ds -> ds.any { it.startsWith("TS2540") && "value" in it } }
                    edit(writable)
                    awaitUpdate()
                    diagnostics("native restored") { ds -> ds.none { it.startsWith("TS2540") } }
                } finally {
                    update(originalTS)
                    edit(original)
                    awaitUpdate()
                }
                check("draftCount" !in complete("fromModule") && emitted()==disk && path.readText()==original)
                println("[live] native reference, deep proxy, readonly and undo passed")
            }

            suspend fun verifyCollectionEdits() {
                val maps = original + """

                    fun pageCounts() = mutableMapOf("kt" to 256.0)
                    fun labels() = mutableSetOf("kotlin")
                    fun indexBooks() = linkedMapOf("kt" to current())
                    fun grouped() = mutableMapOf("kt" to mutableSetOf("book"))
                """.trimIndent()+"\n"
                val usage = originalTS + """

                    const counts = fromModule.pageCounts()
                    const names = fromModule.labels()
                    const title: string = fromModule.indexBooks().get("kt")!.title
                    counts.set("kt", 200)
                    names.add("ts")
                    counts.set("kt", "bad")
                    fromModule.grouped().get("kt")!.add("new")
                    fromModule.grouped().set("js", new Set<string>())
                """.trimIndent()+"\n"
                suspend fun updateTs(text:String) = withContext(Dispatchers.EDT) {
                    WriteCommandAction.runWriteCommandAction(project) { editor.document.setText(text) }
                    pm.commitDocument(editor.document)
                }
                edit(maps)
                awaitUpdate()
                check(complete("fromModule").containsAll(listOf("pageCounts","labels","indexBooks","grouped"))) { live.failure.orEmpty() }
                updateTs(usage)
                diagnostics("mutable collections") { ds ->
                    ds.count { it.startsWith("TS2345") }==2 &&
                        ds.none { "'pageCounts'" in it || "'labels'" in it || "'indexBooks'" in it || "'grouped'" in it ||
                            "'set'" in it || "'add'" in it }
                }
                edit(maps.replace("mutableMapOf","mapOf").replace("mutableSetOf","setOf"))
                awaitUpdate()
                diagnostics("readonly collections") { ds ->
                    ds.count { "TS2339" in it && "'set'" in it }==3 &&
                        ds.count { "TS2339" in it && "'add'" in it }==2
                }
                updateTs(originalTS)
                edit(original)
                awaitUpdate()
                check("pageCounts" !in complete("fromModule") && emitted()==disk)
                println("[live] unsaved Map/Set types, readonly updates and recovery")
            }

            suspend fun verifyConcurrentEditors() {
                val stable=live.published
                edit(original.replace("海风来信","海风来信 II"),false)
                awaitUpdate()
                check(live.published==stable && live.lastAnalyzed.isEmpty())
                edit(original)
                awaitUpdate()
                // The built-in TS update context must keep a user's unsaved
                // consumer buffer when the FIR producer also has a draft.
                val draftTS=originalTS+"\nexport const editing: string = fromFile.unsavedTitle\n"
                suspend fun editTS(text:String) {
                    withContext(Dispatchers.EDT) {
                        WriteCommandAction.runWriteCommandAction(project) { editor.document.setText(text) }
                        pm.commitDocument(editor.document)
                    }
                }
                suspend fun snapshotAfter(revision:Long):ReferenceSnapshot = withTimeout(15000) {
                    while ((sync.references.current?.revision ?: -1)<=revision) delay(20)
                    checkNotNull(sync.references.current)
                }
                val old=snapshotAfter(-1)
                val release=CompletableDeferred<Unit>()
                val delayed=CoroutineScope(currentCoroutineContext()).launch(Dispatchers.IO) {
                    release.await()
                    sync.references.publish(old.revision,old,null)
                    sync.references.publish(old.revision,null,"late error")
                }
                editTS(draftTS)
                diagnostics("ts-draft") { d->d.any { "'unsavedTitle'" in it && "TS2339" in it } }
                edit(added.replace("val edition","val unsavedTitle"))
                awaitUpdate()
                check("unsavedTitle" in complete("fromFile"))
                diagnostics("both-drafts") { d->d.none { "'unsavedTitle'" in it } && d.any { "TS2322" in it } }
                val latest=snapshotAfter(old.revision)
                release.complete(Unit)
                delayed.join()
                check(sync.references.current===latest && sync.references.failure==null)
                check("unsavedTitle" in complete("fromFile"))
                println("[live] discarded late success and failure after editing both documents")
                check(editor.document.text==draftTS && consumer.readText()==originalTS && path.readText()==original)
                edit(original)
                awaitUpdate()
                diagnostics("ts-draft-again") { d->d.any { "'unsavedTitle'" in it && "TS2339" in it } }
                editTS(originalTS)
                println("[live] unchanged public signature and concurrent Kotlin/TS drafts")
            }

            suspend fun verifyFirstExport() {
                val reader = root.resolve("src/Reader.kt")
                val savedReader = reader.readText()
                val readerFile = checkNotNull(fs.refreshAndFindFileByIoFile(reader))
                val readerDoc = readAction { checkNotNull(fm.getDocument(readerFile)) }
                suspend fun changeReader(text:String) {
                    withContext(Dispatchers.EDT) { WriteCommandAction.runWriteCommandAction(project) { readerDoc.setText(text) } }
                    awaitUpdate()
                }
                diagnostics("first-export-before") { d->d.count { "'firstDraft'" in it }==2 }
                val draft = "fun firstDraft(book: Book) = book.title\n"
                changeReader(savedReader+"\n"+draft)
                check("firstDraft" in complete("fromReader") && "firstDraft" in complete("allBooks"))
                fun exported(d:List<String>) = d.none { "'firstDraft'" in it } && d.any { "TS2322" in it }
                if (coldEdit) errors().let { check(exported(it)) { "Stale first export diagnostics: $it" } }
                else diagnostics("first-export-added",::exported)
                changeReader(savedReader+"\n@dev.kjs.JsIgnore "+draft)
                check("firstDraft" !in complete("fromReader") && "firstDraft" !in complete("allBooks"))
                changeReader("@file:dev.kjs.JsIgnore\n"+savedReader+"\n"+draft)
                check("firstDraft" !in complete("fromReader") && "firstDraft" !in complete("allBooks"))
                changeReader(savedReader+"\n"+draft)
                check("firstDraft" in complete("fromReader") && "firstDraft" in complete("allBooks"))
                changeReader(savedReader)
                check("firstDraft" !in complete("fromReader") && "firstDraft" !in complete("allBooks"))
                diagnostics("first-export-reverted") { d->d.count { "'firstDraft'" in it }==2 }
                check(reader.readText()==savedReader && emitted()==disk)
                println("[live] first export from previously unexported Reader.kt, direct import and module entry")
            }

            suspend fun verifyRemoval() {
                val withoutFunction = original.substringBeforeLast("fun current(")
                edit(withoutFunction)
                awaitUpdate()
                val names=complete("fromModule")
                check("current" !in names) { "Deleted export still present: $names" }
                fun removed(d:List<String>) = d.any { "TS2339" in it && "'current'" in it }
                if (coldEdit) errors().let { check(removed(it)) { "Stale removal diagnostics: $it" } }
                else diagnostics("removed-function",::removed)
                val withoutProperty = original.lines().filterNot { "inventoryId" in it }.joinToString("\n")
                edit(withoutProperty)
                awaitUpdate()
                check("code" !in complete("fromVirtual") && "current" in complete("fromModule"))
                diagnostics("removed-alias") { d->d.any { "TS2339" in it && "'code'" in it } }
                println("[live] removed a baseline function and a JsName property")
                edit(original.lines().filterNot { "val caption" in it }.joinToString("\n"))
                withTimeout(4000) { while(live.completed!=live.requested) delay(10) }
                check("caption" !in complete("fromFile"))
                diagnostics("removed-caption") { d->d.any { "TS2339" in it && "'caption'" in it } }
                check(live.failure?.contains("summary")==true) { live.failure.orEmpty() }
                println("[live] broken inferred dependent retained only its previous signature")
                edit(original)
                withTimeout(4000) { while(live.failure!=null || live.completed!=live.requested) delay(10) }
            }

            suspend fun verifyMemberTypes() {
                edit(original.replace("class Book(","data class Book("))
                awaitUpdate()
                check("copy" in complete("fromFile"))
                edit(original)
                awaitUpdate()
                check("copy" !in complete("fromVirtual"))
                val extra=original.replace("val caption:", """
                    @JsName("pretty") fun format(prefix: String = "") = prefix + title
                    val status = "new"
                    val caption:
                """.trimIndent().trim())+"\nval category = \"fiction\"\n"
                edit(extra)
                awaitUpdate()
                check(complete("fromFile").containsAll(listOf("pretty","status")))
                check("format" !in complete("fromVirtual") && "category" in complete("fromModule"))
                diagnostics("read-only") { d->d.none { "'pretty'" in it || "'category'" in it } &&
                    d.any { it.startsWith("TS2540") && "'status'" in it } }
                edit(extra.replace("val status","var status").replace("prefix: String = \"\"","prefix: Int = 4")
                    .replace("prefix + title","title + prefix").replace("category = \"fiction\"","category = 42"))
                awaitUpdate()
                diagnostics("method-change") { d->d.none { "'status'" in it } && d.any { it.startsWith("TS2345") } &&
                    d.count { it.startsWith("TS2322") }==2 }
                edit(original)
                awaitUpdate()
                check("pretty" !in complete("fromFile") && "category" !in complete("fromModule"))
                println("[live] class method, default argument, JsName, val/var and top-level property")
            }

            suspend fun measureWarmEdits() {
                val rounds = System.getenv("KJS_LIVE_ROUNDS")?.toIntOrNull()?.coerceIn(1,30) ?: 2
                println("[live] warm samples begin")
                repeat(rounds) {
                    verify("field-add",added,"string")
                    verify("field-change",changed,"number")
                    verify("field-delete",original)
                    verify("function-add",function,func="string")
                    verify("function-change",function.replace(" = book.title"," = book.title.length"),func="number")
                    verify("function-delete",original)
                }
            }

            suspend fun verifyRapidEdits() {
                val before = live.published
                repeat(20) { edit(if (it%2==0) added else changed,false) }
                awaitUpdate()
                check(live.published<before+20)
                check("edition" in complete("fromFile"))
                diagnostics("rapid") { d->d.count { it.startsWith("TS2322") }==2 }
                println("[live] 20 rapid edits, "+(live.published-before)+" publications")
                edit(changed+"\nfun broken(",false)
                withTimeout(4000) { while(live.failure==null) delay(20) }
                check("edition" in complete("fromVirtual"))
                check(emitted()==disk && path.readText()==original)
                edit(original)
                withTimeout(4000) { while(live.failure!=null || live.completed!=live.requested) delay(20) }
                check("edition" !in complete("fromFile"))
                println("[live] partial syntax kept the last valid view and recovered")
                check(path.readText()==original && consumer.readText()==originalTS && emitted()==disk)
                check(dir.resolve(".generated-by-kjs").readText()==model && sync.client===initial)
            }

            suspend fun verifySave() {
                if (System.getenv("KJS_LIVE_SAVE")=="1") {
                    // Separate lifecycle check after the strictly unsaved tests.
                    edit(added)
                    awaitUpdate()
                    withContext(Dispatchers.EDT) { fm.saveDocument(doc) }
                    withTimeout(60000) {
                        while (sync.client===initial || sync.declarations==null || !live.hasSource(path.path)) {
                            check(sync.failure==null && live.failure==null) { sync.failure ?: live.failure.orEmpty() }
                            delay(100)
                        }
                    }
                    check(path.readText()==added && emitted().values.any { "edition" in it.second })
                    // No retry. The first completion after a saved baseline
                    // is announced must already see the acknowledged state.
                    for (receiver in listOf("fromFile","fromVirtual")) {
                        val keys = complete(receiver)
                        check("edition" in keys) { "Stale saved completion for $receiver: $keys" }
                    }
                    edit(changed)
                    awaitUpdate()
                    diagnostics("after-save") { d->d.count { it.startsWith("TS2322") }==2 }
                    edit(added)
                    awaitUpdate()
                    diagnostics("after-save-restored") { d->d.count { it.startsWith("TS2322") }==1 }
                    println("[live] re-synced saved baseline and continued editing")
                }
            }

            verifyAutomaticMarkup()
            verifyEdits()
            verifyCoroutineEdits()
            verifyCollectionEdits()
            verifyNativeEdits()
            verifyConcurrentEditors()
            verifyFirstExport()
            verifyRemoval()
            verifyServiceRestart()
            verifyMemberTypes()
            measureWarmEdits()
            verifyRapidEdits()
            verifySave()
            withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
            root.resolve(".kjs/verified").writeText("OK")
            println("[live] PASS")
            exitProcess(0)
        } catch (t:Throwable) { t.printStackTrace(); exitProcess(1) }
    }
}
