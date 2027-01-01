package dev.kjs.query

import com.intellij.codeInsight.TargetElementUtil
import com.intellij.codeInsight.template.impl.TemplateManagerImpl
import com.intellij.codeInsight.navigation.actions.GotoDeclarationAction
import com.intellij.openapi.actionSystem.*
import com.intellij.openapi.actionSystem.impl.SimpleDataContext
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.readAction
import com.intellij.openapi.application.smartReadAction
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.command.undo.UndoManager
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.TestDialogManager
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiManager
import com.intellij.psi.search.searches.ReferencesSearch
import com.intellij.refactoring.rename.RenameProcessor
import com.intellij.refactoring.rename.RenamePsiElementProcessor
import com.intellij.refactoring.rename.RenameDialog
import com.intellij.refactoring.rename.RenamerFactory
import com.intellij.ui.UiInterceptors
import kotlinx.coroutines.*
import org.jetbrains.kotlin.psi.KtClass
import org.jetbrains.kotlin.psi.KtFile
import java.io.File

internal suspend fun verifySourceReferences(project: Project,root:File,sync:ProjectSync) {
    suspend fun awaitIndex():ReferenceSnapshot = withTimeout(90000) {
        while (sync.references.current==null) {
            check(sync.failure==null && sync.references.failure==null) { "Sync ${sync.failure}, references ${sync.references.failure}" }
            delay(150)
        }
        checkNotNull(sync.references.current)
    }
    val initial = awaitIndex()
    val roundtrip = File(root,"src/ReadSummary.kt").isFile
    val flow = File(root,"src/Flow.kt").isFile
    val calls = File(root,"src/Calls.kt").isFile
    val higher = File(root,"src/Higher.kt").isFile
    val containers = File(root,"src/Containers.kt").isFile
    val nativeReads = if (containers) listOf("books.first().title","state.value.title","selected.value.title")
        .map { "NativeReads.kt" to it } else emptyList()
    val slots = File(root,"src/RowSlots.kt").isFile
    val slotBooks = if (slots) listOf("books, rowKey = \"title\"","text(it.title)","cell.item.title") else emptyList()
    val slotAlbums = if (slots) listOf("albums, rowKey = \"title\"","music.title","slot.item.title") else emptyList()
    val typeKeys = if (slots) listOf("Column<Book, \"title\"", "Book[\"title\"", "keyof Book = \"title\"", "volume, \"title\"") else emptyList()
    val containerBooks = if (containers) listOf("books.first().title","books[0].title","headOf(books).title",
        "it.title","keptBooks.last().title","}.first().title","item.title","state.value.title",
        "selected.value.title","proxy.title","unref(state).title") else emptyList()
    val containerAlbums = if (containers) listOf("other.value.title","headOf(albums).title","albums.first().title") else emptyList()
    val higherBooks = if (higher) listOf("val shared = { current.title","read().title","read.invoke().title",
        "invokeNow(read).title","forwardMap(a) { value -> identity(value) }.title","copy().title",
        "later().title","wrapped().title","twice(read).title","val changed = current.title") else emptyList()
    val higherAlbums = if (higher) listOf("invokeNow { b }.title","mapper = { it }).title","music().title") else emptyList()
    val callBooks = if (calls) listOf("custom.title","it.title","this.title","a.run { title }","result.title",
        "value.title","alsoResult.title","val inside = slot.title","val eighth = slot.title",
        "val ninth = saved.title","val tenth = slot.title") else emptyList()
    val callAlbums = if (calls) listOf("chooseView(b, fromAlbum(album), flag).title","item.title","returned.title",
        "println(b.title)") else emptyList()
    val bookReads = if (flow) listOf("initial.title","forward(initial).title","selected.title","chosen.title",
        "val after = current.title","copied.title","val assigned = current.title","identity(live).title") else emptyList()
    val albumReads = if (flow) listOf("val before = other.title","val reset = other.title",
        "val albumOnly = other.title","return rejected.title") else emptyList()
    val extra = buildList {
        if (roundtrip) addAll(listOf("summary.ts","ReadSummary.kt","SummaryCard.vue"))
        if (flow) addAll(listOf("Flow.kt","Pass.kt","flow.ts"))
        if (calls) addAll(listOf("Calls.kt","CallHelpers.kt"))
        if (higher) addAll(listOf("Higher.kt","HigherHelpers.kt"))
        if (containers) add("Containers.kt")
        if (slots) addAll(listOf("RowSlots.kt","keys.ts"))
    }
    val projected = bookReads.map { "Flow.kt" to it } + callBooks.map { "Calls.kt" to it } +
        higherBooks.map { "Higher.kt" to it } + containerBooks.map { "Containers.kt" to it } +
        slotBooks.map { "RowSlots.kt" to it } + typeKeys.map { "keys.ts" to it }
    val projectedCount = (if (roundtrip) 12 else 8) + (if (flow) 1 else 0) + projected.size
    verifyNpmNavigation(project,root)
    println("[references] mapped ${initial.uses.groupingBy { it.key.owner+"."+it.key.name }.eachCount()} issues=${initial.problems}")
    check(initial.problems.isEmpty())
    val manager = PsiDocumentManager.getInstance(project)
    val files = (listOf("Book.kt","Reader.kt","catalog.ts","reader.js","BookCard.vue","labels.ts")+extra+
        nativeReads.map { it.first }.distinct()).associateWith {
        val path = File(root,"src/$it")
        val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(path))
        readAction { checkNotNull(PsiManager.getInstance(project).findFile(vf)) }
    }
    val docs = readAction { files.mapValues { checkNotNull(manager.getDocument(it.value)) } }
    // Inspect only kjs contributions. The JS plugin is free to offer other
    // operations at a local declaration or a shorthand destructuring key.
    fun assertOption(name:String, expr:String, word:String, property:String? = null) {
        val factory = RenamerFactory.EP_NAME.extensionList.filterIsInstance<KjsPropertyRenamers>().single()
        val doc = docs.getValue(name)
        val editor = EditorFactory.getInstance().createEditor(doc,project)
        try {
            val offset = doc.text.indexOf(expr).also { check(it>=0) } + expr.lastIndexOf(word).also { check(it>=0) }
            val context = SimpleDataContext.builder().add(CommonDataKeys.PROJECT,project).add(CommonDataKeys.EDITOR,editor).build()
            for (at in listOf(offset,offset+word.length)) {
                editor.caretModel.moveToOffset(at)
                val choices = factory.createRenamers(context).map { it.presentableText }
                check(choices == listOfNotNull(property?.let { "Rename Kotlin property '$it'" })) { "$expr at $at: $choices" }
            }
        } finally { EditorFactory.getInstance().releaseEditor(editor) }
    }
    val reader = docs.getValue("reader.js")
    withContext(Dispatchers.EDT) {
        WriteCommandAction.runWriteCommandAction(project) { reader.insertString(0,"// 📚 draft\n") }
        manager.commitDocument(reader)
    }
    val draft = awaitIndex()
    check(draft.revision > initial.revision)
    val before = docs.mapValues { it.value.text }
    val picks = draft.uses.filter { it.key.owner=="Book" && it.key.name=="title" }
    if (slots) for (hit in draft.uses.filter { it.file.endsWith("/RowSlots.kt") || it.file.endsWith("/keys.ts") }) {
        val text=before.getValue(File(hit.file).name)
        val line=text.take(hit.start).substringAfterLast('\n').trim()
        println("[slots] $line${hit.key.name} -> ${hit.key.firKey} ${hit.form}")
    }
    if (containers) for (hit in draft.uses.filter { it.file.endsWith("/Containers.kt") }) {
        val line = before.getValue("Containers.kt").take(hit.start).substringAfterLast('\n').trim()
        println("[containers] $line${hit.key.name} -> ${hit.key.firKey} ${hit.form}")
    }
    if (higher) for (hit in draft.uses.filter { it.file.endsWith("/Higher.kt") }) {
        val line = before.getValue("Higher.kt").take(hit.start).substringAfterLast('\n').trim()
        println("[higher] $line${hit.key.name} -> ${hit.key.firKey} ${hit.form}")
    }
    if (flow) for (hit in draft.uses.filter { it.file.endsWith("/Flow.kt") }) {
        val line = before.getValue("Flow.kt").take(hit.start).substringAfterLast('\n').trim()
        println("[flow] $line${hit.key.name} -> ${hit.key.firKey} ${hit.form}")
    }
    if (calls) for (hit in draft.uses.filter { it.file.endsWith("/Calls.kt") }) {
        val line = before.getValue("Calls.kt").take(hit.start).substringAfterLast('\n').trim()
        println("[calls] $line${hit.key.name} -> ${hit.key.firKey} ${hit.form}")
    }
    check(picks.size==projectedCount) { "Expected $projectedCount mapped Book references, got ${picks.size}" }
    val origin = picks.first().key.symbol()
    if (roundtrip) check(picks.all { it.key.firKey=="books.Book.title" }) { "Missing KMR FIR identity: $origin" }
    val graph = draft.kmr.graph
    if (roundtrip) {
        val fixed = draft.uses.first { it.key.name=="code" }
        check(fixed.key.firKey=="books.Book.inventoryId")
        check(graph.trace(graph.at(fixed.file,fixed.start).single()).naming==dev.evilkt.kmr.compiler.NamingPolicy.FIXED)
    }
    check(graph.revision==draft.revision && graph.usages(origin).size==projectedCount)
    val derived = picks.first { it.projection!=null }
    val mapped = graph.at(derived.file,derived.start).single()
    check(graph.trace(mapped).unique==origin)
    check(graph.binding(checkNotNull(mapped.binding))==mapped.target)
    check(graph.relations(mapped.target).single().kind==dev.evilkt.kmr.compiler.RelationKind.DERIVED)
    check(graph.parts(graph.relations(mapped.target).single().to).isNotEmpty())
    println("[references] KMR: ${picks.size} mapped references, ${picks.count { it.file.endsWith(".kt") }} Kotlin projections")
    val field = readAction {
        val cls = (files.getValue("Book.kt") as KtFile).declarations.filterIsInstance<KtClass>().first { it.name=="Book" }
        cls.primaryConstructorParameters.first { it.name=="title" }
    }
    val ts = docs.getValue("catalog.ts")
    fun blocked(name:String,expected:String) {
        val issue=runCatching {
            RenameProcessor(project,field,name,false,false).prepareRenaming(field,name,linkedMapOf())
        }.exceptionOrNull()
        check(issue is com.intellij.util.IncorrectOperationException && expected in issue.message.orEmpty()) { "$issue" }
        println("[references] blocked: "+issue.message)
    }
    if (flow) {
        suspend fun replace(name: String, text: String): ReferenceSnapshot {
            val document = docs.getValue(name)
            val old = awaitIndex().revision
            withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { document.setText(text) }
                check(sync.references.current==null) { "Stale KMR index after $name changed" }
                manager.commitDocument(document)
            }
            return awaitIndex().also { check(it.revision>old && it.problems.isEmpty()) }
        }
        val path = files.getValue("Flow.kt").virtualFile.path
        val changed = before.getValue("Flow.kt") + """
            |private fun ambiguous(book: Book, album: Album, flag: Boolean, i: Int): String {
            |    val either = if (flag) selectBook(book) else albumView(album)
            |    val choice = when (i) { 1 -> identity(bookView(book)); else -> albumView(album) }
            |    var current = selectBook(book)
            |    if (flag) current = albumView(album)
            |    val branch = current.title
            |    current = selectBook(book)
            |    val definite = current.title
            |    var escaped = selectBook(book)
            |    val update = { escaped = albumView(album) }
            |    if (flag) update()
            |    val capture = escaped.title
            |    fun <T> opaque(x: T): T { println(x); return x }
            |    val partial = if (flag) selectBook(book) else opaque(albumView(album))
            |    val unknown = partial.title
            |    return either.title + choice.title + branch + definite
            |}
            """.trimMargin()
        val mixed = replace("Flow.kt",changed)
        for (expr in listOf("either.title","choice.title","val branch = current.title","escaped.title")) {
            val offset = changed.lastIndexOf(expr) + expr.indexOf("title")
            val matches = mixed.uses.filter { it.file==path && it.start==offset }
            check(matches.map { it.key.owner }.toSet()==setOf("Book","Album") &&
                matches.all { it.form==UsageForm.UNCERTAIN }) { "$expr: $matches" }
            check(mixed.at(path,offset)==null)
            readAction { check(sync.references.goTo(path,offset)==null) }
        }
        val partial = changed.indexOf("partial.title")+8
        check(mixed.at(path,partial)==null && mixed.uses.any { it.file==path && it.start==partial &&
            it.form==UsageForm.UNCERTAIN && it.key.owner=="Book" })
        check(mixed.at(path,changed.lastIndexOf("current.title")+8)?.key?.owner=="Book")
        withContext(Dispatchers.EDT) {
            assertOption("Flow.kt","either.title","title")
            assertOption("Flow.kt","choice.title","title")
            blocked("displayName","Ambiguous")
        }
        check(docs.getValue("Flow.kt").text==changed)
        // Reads can be unambiguous even though renaming would make a later
        // write incompatible with the initial type inferred for the variable.
        val storage = before.getValue("Flow.kt") + """
            |private fun overwrite(book: Book, album: Album, flag: Boolean): String {
            |    var slot = albumView(album)
            |    val original = slot
            |    slot = selectBook(book)
            |    val first = slot.title
            |    val saved = original.title
            |    if (flag) {
            |        slot = albumView(album)
            |        return slot.title
            |    }
            |    return first + saved + slot.title
            |}
            """.trimMargin()
        val reassigned = replace("Flow.kt",storage)
        for ((line,owner) in listOf("val first = slot.title" to "Book","val saved = original.title" to "Album",
            "return slot.title" to "Album","return first + saved + slot.title" to "Book")) {
            val at = storage.lastIndexOf(line)+line.indexOf("title")
            check(reassigned.at(path,at)?.key?.owner==owner) { line }
        }
        withContext(Dispatchers.EDT) { blocked("displayName","Inferred type of 'slot'") }
        check(docs.getValue("Flow.kt").text==storage)
        replace("Flow.kt",before.getValue("Flow.kt"))
        val opaque = replace("Pass.kt",before.getValue("Pass.kt").replace("return value","println(value); return value"))
        val offset = before.getValue("Flow.kt").indexOf("initial.title")+8
        check(opaque.at(path,offset)==null) { "The old generic forwarding proof survived a change in another file" }
        check(replace("Pass.kt",before.getValue("Pass.kt")).at(path,offset)?.key?.owner=="Book")
        println("[flow] ambiguous if/when/stores blocked, strong update and unsaved identity proof recovered")
        if (calls) verifyCallScopes(files.getValue("Calls.kt").virtualFile.path,before,::replace,::blocked)
        if (higher) verifyHigherScopes(files.getValue("Higher.kt").virtualFile.path,before,::replace,::blocked)
        if (containers) verifyContainerScopes(files.getValue("Containers.kt").virtualFile.path,before,::replace,::blocked)
    }
    withContext(Dispatchers.EDT) {
        WriteCommandAction.runWriteCommandAction(project) {
            ts.insertString(ts.textLength,"\nfunction ambiguous(x: Volume | Album) { return x.title }\n")
            check(sync.references.current==null)
            val stale = runCatching { sync.references.checkRename(field,"displayName") }.exceptionOrNull()
            check(stale is com.intellij.util.IncorrectOperationException && "updating" in stale.message.orEmpty())
        }
        manager.commitDocument(ts)
    }
    check(awaitIndex().uses.any { it.form==UsageForm.UNCERTAIN })
    withContext(Dispatchers.EDT) {
        assertOption("catalog.ts","x.title","title")
        assertOption("reader.js","book.title","title")
        blocked("displayName","Ambiguous")
        WriteCommandAction.runWriteCommandAction(project) { ts.setText(before.getValue("catalog.ts")) }
        manager.commitDocument(ts)
    }
    check(awaitIndex().uses.none { it.form==UsageForm.UNCERTAIN })
    withContext(Dispatchers.EDT) {
        assertOption("catalog.ts","preview.title","title","Book.title")
        assertOption("catalog.ts","album.title","title","Album.title")
        assertOption("catalog.ts","book.code","code")
        assertOption("catalog.ts","summary.title","title")
        assertOption("catalog.ts","[title,","title")
        assertOption("catalog.ts","current()","current")
        assertOption("reader.js","unrelated.title","title")
        assertOption("reader.js","\"title\"","title")
        assertOption("labels.ts","decorate(text","decorate")
        assertOption("Book.kt","val title","title")
        if (roundtrip) {
            assertOption("ReadSummary.kt","summary.title","title","Book.title")
            assertOption("ReadSummary.kt","selectBook(book).title","title","Book.title")
            assertOption("ReadSummary.kt","selectBook(other).title","title")
            assertOption("SummaryCard.vue","summary.title","title","Book.title")
        }
        for (expr in bookReads) assertOption("Flow.kt",expr,"title","Book.title")
        for (expr in albumReads) assertOption("Flow.kt",expr,"title","Album.title")
        for (expr in callBooks) assertOption("Calls.kt",expr,"title","Book.title")
        for (expr in callAlbums) assertOption("Calls.kt",expr,"title","Album.title")
        for (expr in higherBooks) assertOption("Higher.kt",expr,"title","Book.title")
        for (expr in higherAlbums) assertOption("Higher.kt",expr,"title","Album.title")
        for (expr in containerBooks) assertOption("Containers.kt",expr,"title","Book.title")
        for (expr in containerAlbums) assertOption("Containers.kt",expr,"title","Album.title")
        for (expr in slotBooks) assertOption("RowSlots.kt",expr,"title","Book.title")
        for (expr in slotAlbums) assertOption("RowSlots.kt",expr,"title","Album.title")
        for (expr in typeKeys) assertOption("keys.ts",expr,"title","Book.title")
        println("[references] name isolation, local symbols, fixed names and caret boundaries passed")
    }
    val found = readAction {
        ReferencesSearch.search(field).findAll().map { ref->
            val name=ref.element.containingFile.name
            println("[references] $name ${ref.rangeInElement} ${ref.javaClass.simpleName} → ${ref.resolve()}")
            name
        }
    }
    if (flow) {
        val album = readAction {
            val cls = (files.getValue("Book.kt") as KtFile).declarations.filterIsInstance<KtClass>().single { it.name=="Album" }
            cls.primaryConstructorParameters.single { it.name=="title" }
        }
        val hits = readAction {
            ReferencesSearch.search(album).findAll().filter { it.element.containingFile.name=="Flow.kt" }
                .map { it.rangeInElement.startOffset }.toSet()
        }
        val text = before.getValue("Flow.kt")
        check(hits==albumReads.map { text.indexOf(it)+it.indexOf("title") }.toSet()) { "Unexpected Album usages: $hits" }
        withContext(Dispatchers.EDT) {
            val editor = EditorFactory.getInstance().createEditor(docs.getValue("Flow.kt"),project)
            try {
                for (at in hits) {
                    val targets=GotoDeclarationAction.findAllTargetElements(project,editor,at+1).orEmpty()
                    check(album in targets && field !in targets)
                }
            } finally { EditorFactory.getInstance().releaseEditor(editor) }
        }
        println("[flow] Album navigation and Find Usages isolated ${hits.size} reads")
        for ((filename,reads) in listOf("Calls.kt" to callAlbums,"Higher.kt" to higherAlbums,"Containers.kt" to containerAlbums,
            "RowSlots.kt" to slotAlbums)) {
            if (reads.isEmpty()) continue
            val expected = reads.map { before.getValue(filename).indexOf(it)+it.indexOf("title") }.toSet()
            val actual = readAction {
                ReferencesSearch.search(album).findAll().filter { it.element.containingFile.name==filename }
                    .map { it.rangeInElement.startOffset }.toSet()
            }
            check(actual == expected) { "Unexpected Album references in $filename: $actual" }
            withContext(Dispatchers.EDT) {
                val editor=EditorFactory.getInstance().createEditor(docs.getValue(filename),project)
                try {
                    for (offset in expected) {
                        val targets=GotoDeclarationAction.findAllTargetElements(project,editor,offset+1).orEmpty()
                        check(album in targets && field !in targets)
                    }
                } finally { EditorFactory.getInstance().releaseEditor(editor) }
            }
            println("[calls] Album navigation and Find Usages isolated ${actual.size} reads in $filename")
        }
    }
    for ((path,count) in mapOf("catalog.ts" to 5,"reader.js" to 1,"BookCard.vue" to 2))
        check(found.count { it==path }==count) { "$path $found" }
    if (roundtrip) check(found.count { it=="ReadSummary.kt" }==2 && found.count { it=="SummaryCard.vue" }==1 &&
        found.count { it=="summary.ts" }==1) { found }
    if (flow) check(found.count { it=="Flow.kt" }==bookReads.size && found.count { it=="flow.ts" }==1) { found }
    if (calls) check(found.count { it=="Calls.kt" }==callBooks.size) { found }
    if (higher) check(found.count { it=="Higher.kt" }==higherBooks.size) { found }
    if (containers) check(found.count { it=="Containers.kt" }==containerBooks.size) { found }
    if (containers) check(found.count { it=="NativeReads.kt" }==nativeReads.size) { found }
    if (slots) {
        check(found.count { it=="RowSlots.kt" }==slotBooks.size)
        check(found.count { it=="keys.ts" }==typeKeys.size)
        withContext(Dispatchers.EDT) {
            val doc = docs.getValue("RowSlots.kt")
            val editor = EditorFactory.getInstance().createEditor(doc,project)
            try {
                for ((arg,original) in mapOf("rows" to "rows","rowKey" to "rowKey","slotCell" to "cell","onSelect" to "select")) {
                    val at = doc.text.indexOf("$arg =").also { check(it>=0) }
                    val targets=GotoDeclarationAction.findAllTargetElements(project,editor,at+1).orEmpty()
                    println("[slots] $arg → "+targets.map { "${it.containingFile.name}@${it.textOffset}:${it.text.take(22)}" })
                    check(targets.any { it.containingFile.name=="Records.vue" && it.text==original }) {
                        "Missing $arg origin: "+draft.navigation.filter { it.key.path.endsWith("/RowSlots.kt") }
                    }
                    check(draft.at(files.getValue("RowSlots.kt").virtualFile.path,at)==null)
                }
            } finally { EditorFactory.getInstance().releaseEditor(editor) }
        }
    }
    withContext(Dispatchers.EDT) {
        val more = if (roundtrip) listOf("ReadSummary.kt" to "summary.title","SummaryCard.vue" to "summary.title") else emptyList()
        for ((name,pattern) in listOf("catalog.ts" to "preview.title","reader.js" to "book.title","BookCard.vue" to "book.title","Book.kt" to "decorate(title)") + more + projected + nativeReads) {
            val doc = docs.getValue(name)
            val editor = EditorFactory.getInstance().createEditor(doc,project)
            try {
                val at = doc.text.lastIndexOf(pattern)+if (name=="Book.kt") 2 else pattern.lastIndexOf("title")+1
                val targets = GotoDeclarationAction.findAllTargetElements(project,editor,at).orEmpty()
                println("[references] goto $name → "+targets.map { it.toString()+"@"+it.containingFile.name })
                if (name=="Book.kt") check(targets.any { it.containingFile.name=="labels.ts" })
                else check(targets.any { it==field })
            } finally { EditorFactory.getInstance().releaseEditor(editor) }
        }
        println("[references] processor "+RenamePsiElementProcessor.forElement(field))
        check(RenamePsiElementProcessor.allForElement(field).any { it is KjsRenameGuard })
        blocked("code","already exists")
        check(docs.mapValues { it.value.text }==before)
    }
    val rename = withContext(Dispatchers.EDT) { RenameProcessor(project,field,"displayName",false,false) }
    withContext(Dispatchers.Default) {
        readAction {
            val preview = rename.findUsages()
            println("[references] preview = "+preview.map { it.element?.containingFile?.name })
            check(preview.count { it.element?.containingFile?.name in (listOf("reader.js","catalog.ts","BookCard.vue")+extra) }==projectedCount)
        }
    }
    withContext(Dispatchers.EDT) {
        rename.setPreviewUsages(false)
        rename.run()
        manager.commitAllDocuments()
    }
    val after = docs.mapValues { it.value.text }
    if (containers) {
        val expected = nativeReads.fold(before.getValue("NativeReads.kt")) { text, (_,expr) ->
            text.replace(expr,expr.replace(".title",".displayName"))
        }
        check(after.getValue("NativeReads.kt")==expected) { after.getValue("NativeReads.kt") }
    }
    if (slots) for ((filename,patterns) in listOf("RowSlots.kt" to slotBooks,"keys.ts" to typeKeys)) {
        val expected = patterns.fold(before.getValue(filename)) { text, expr ->
            text.replace(expr,expr.replace("title","displayName"))
        }
        check(after.getValue(filename)==expected) { after.getValue(filename) }
    }
    if (containers) {
        val expected = containerBooks.fold(before.getValue("Containers.kt")) { text, expr ->
            text.replace(expr,expr.replace(".title",".displayName"))
        }
        check(after.getValue("Containers.kt")==expected) { after.getValue("Containers.kt") }
    }
    if (higher) {
        val expected = higherBooks.fold(before.getValue("Higher.kt")) { text, expr ->
            text.replace(expr,expr.replace("title","displayName"))
        }
        check(after.getValue("Higher.kt")==expected) { after.getValue("Higher.kt") }
    }
    if (calls) {
        val expected = callBooks.fold(before.getValue("Calls.kt")) { text, expr ->
            text.replace(expr,expr.replace("title","displayName"))
        }
        check(after.getValue("Calls.kt")==expected) { after.getValue("Calls.kt") }
    }
    if (flow) {
        val expected = bookReads.fold(before.getValue("Flow.kt")) { text, expr ->
            text.replace(expr,expr.replace(".title",".displayName"))
        }
        check(after.getValue("Flow.kt")==expected) { after.getValue("Flow.kt") }
        check(after.getValue("flow.ts")==before.getValue("flow.ts").replace("Pick<Book, \"title\">","Pick<Book, \"displayName\">"))
    }
    for ((key,src) in after) println("[references] $key = "+src.take(440).replace("\n"," "))
    check("val displayName:" in after.getValue("Book.kt"))
    check("book.displayName" in after.getValue("Reader.kt") && "album.title" in after.getValue("Reader.kt"))
    check("displayName: title" in after.getValue("catalog.ts"))
    check("book[\"displayName\"]" in after.getValue("catalog.ts"))
    check("Pick<Volume, \"displayName\">" in after.getValue("catalog.ts"))
    check("preview.displayName, album.title, summary.title" in after.getValue("catalog.ts"))
    check("{ title: book.displayName }" in after.getValue("catalog.ts"))
    check("book.displayName + unrelated.title" in after.getValue("reader.js"))
    check("props.book.displayName" in after.getValue("BookCard.vue") && "{{ book.displayName }}" in after.getValue("BookCard.vue"))
    val renamed = awaitIndex()
    println("[references] unsaved reindex "+renamed.uses.groupingBy { it.key.name }.eachCount())
    check(renamed.uses.count { it.key.name=="displayName" }==projectedCount)
    if (roundtrip) {
        check("Pick<Book, \"displayName\">" in after.getValue("summary.ts"))
        check("{{ summary.displayName }}" in after.getValue("SummaryCard.vue"))
        val kotlin = after.getValue("ReadSummary.kt")
        check("summary.displayName" in kotlin && "selectBook(book).displayName" in kotlin)
        check("selectBook(other).title" in kotlin && "as selectBook" in kotlin)
    }
    readAction {
        val file = files.getValue("BookCard.vue")
        val target = sync.references.goTo(file.virtualFile.path,file.text.lastIndexOf("book.displayName")+6)
        check(target?.text?.contains("displayName")==true)
    }
    val changed = root.resolve(".kjs/renamed")
    changed.mkdirs()
    for ((name,value) in after) changed.resolve(name).writeText(value)
    withContext(Dispatchers.EDT) {
        val undo=UndoManager.getInstance(project)
        val previous = TestDialogManager.setTestDialog { message ->
            check(("Undo" in message || "Redo" in message) && "displayName" in message) { message }
            Messages.OK
        }
        try {
            check(undo.isUndoAvailable(null))
            undo.undo(null)
            manager.commitAllDocuments()
            check(docs.mapValues { it.value.text }==before) { "Cross-language undo failed" }
            check(undo.isRedoAvailable(null))
            undo.redo(null)
            manager.commitAllDocuments()
            check(docs.mapValues { it.value.text }==after) { "Cross-language redo failed" }
            undo.undo(null)
            manager.commitAllDocuments()
        } finally { TestDialogManager.setTestDialog(previous) }
    }
    check(docs.mapValues { it.value.text }==before) { "Cross-language undo failed" }
    check(awaitIndex().uses.count { it.key.name=="title" && it.key.owner=="Book" }==projectedCount)
    println("[references] native rename, undo and redo passed")
    // Start from the editor/caret, including the platform PSI data rule.
    // Select the registered Kotlin option if JS also offers a local rename.
    suspend fun renameFrom(name:String, expr:String, from:String, to:String, expected:Map<String,String>, inline:Boolean=false) {
        withContext(Dispatchers.EDT) {
            val doc = docs.getValue(name)
            val file = files.getValue(name)
            val editor = EditorFactory.getInstance().createEditor(doc,project,file.virtualFile,false)
            if (editor.virtualFile==null) (editor as com.intellij.openapi.editor.ex.EditorEx).setFile(file.virtualFile)
            val lifetime = Disposer.newDisposable()
            try {
                val at = doc.text.indexOf(expr).also { check(it>=0) }+expr.indexOf(from).also { check(it>=0) }+1
                editor.caretModel.moveToOffset(at)
                if (file is KtFile) editor.settings.isVariableInplaceRenameEnabled = inline
                val psiAtCaret = withContext(Dispatchers.Default) {
                    smartReadAction(project) { TargetElementUtil.findTargetElement(editor,TargetElementUtil.getInstance().allAccepted) }
                }
                val context = SimpleDataContext.builder()
                    .add(CommonDataKeys.PROJECT,project)
                    .add(CommonDataKeys.PSI_ELEMENT,psiAtCaret)
                    .add(CommonDataKeys.EDITOR,editor)
                    .add(CommonDataKeys.CARET,editor.caretModel.currentCaret)
                    .add(CommonDataKeys.PSI_FILE,file)
                    .add(CommonDataKeys.VIRTUAL_FILE,file.virtualFile)
                    .add(LangDataKeys.CONTEXT_LANGUAGES,file.viewProvider.languages.toTypedArray())
                    .build()
                // A live Kotlin declaration update may invalidate the first TS response
                // while the platform resolves the caret. Select only from a current index.
                val candidates = withTimeout(90000) {
                    var options: List<com.intellij.refactoring.rename.Renamer>? = null
                    while (options == null) {
                        val revision = awaitIndex()
                        val found = withContext(Dispatchers.Default) {
                            smartReadAction(project) { RenamerFactory.EP_NAME.extensionList.flatMap { it.createRenamers(context) } }
                        }
                        if (sync.references.current === revision) options = found
                    }
                    options
                }
                println("[references] $name $expr at $psiAtCaret candidates "+candidates.map { it.presentableText })
                val option = if (file is KtFile && name !in setOf("ReadSummary.kt","Flow.kt","Calls.kt","Higher.kt","Containers.kt","RowSlots.kt")) candidates.single()
                    else candidates.single { it.presentableText=="Rename Kotlin property 'Book.$from'" }
                var dialogs = 0
                UiInterceptors.registerPossible(lifetime,
                    object : UiInterceptors.UiInterceptor<RenameDialog>(RenameDialog::class.java) {
                        override fun doIntercept(dialog:RenameDialog) {
                            dialogs++
                            println("[references] dialog "+dialog.psiElement+" "+dialog.psiElement.containingFile.name+
                                " (comments="+dialog.isSearchInComments+", text="+dialog.isSearchInNonJavaFiles+")")
                            check(dialog.psiElement.containingFile == files.getValue("Book.kt"))
                            // Match the Refactor button. The unshown dialog defaults to Preview.
                            dialog.setPreviewResults(false)
                            dialog.cbSearchInComments.isSelected = false
                            try { dialog.performRename(to) } finally { dialog.close() }
                        }
                    })
                if (candidates.size==1) {
                    val action = checkNotNull(ActionManager.getInstance().getAction(IdeActions.ACTION_RENAME))
                    val event = AnActionEvent.createEvent(action,context,null,ActionPlaces.EDITOR_POPUP,ActionUiKind.POPUP,null)
                    action.actionPerformed(event)
                } else option.performRename()
                if (inline) {
                    check(dialogs==0)
                    val state = withTimeout(15000) {
                        while (TemplateManagerImpl.getTemplateState(editor)==null) delay(50)
                        checkNotNull(TemplateManagerImpl.getTemplateState(editor))
                    }
                    val range = checkNotNull(state.currentVariableRange)
                    check(doc.getText(range)==from)
                    val stable = checkNotNull(sync.references.current)
                    WriteCommandAction.runWriteCommandAction(project) {
                        doc.replaceString(range.startOffset,range.endOffset,to)
                    }
                    manager.commitAllDocuments()
                    check(sync.references.current === stable) { "Provisional Kotlin name invalidated the index" }
                    state.gotoEnd(false)
                    withTimeout(15000) { while ("book.$to" !in reader.text) delay(50) }
                } else check(dialogs==1) { "No native rename dialog" }
                manager.commitAllDocuments()
                check(docs.mapValues { it.value.text }==expected) {
                    "Rename from $name ($expr) differed from Kotlin: "+docs.filter { it.value.text!=expected[it.key] }.mapValues { it.value.text }
                }
            } finally {
                Disposer.dispose(lifetime)
                EditorFactory.getInstance().releaseEditor(editor)
            }
        }
        check(awaitIndex().uses.count { it.key.name==to && it.key.owner=="Book" }==projectedCount)
    }
    suspend fun undoRename(to:String, from:String, expected:Map<String,String>) {
        withContext(Dispatchers.EDT) {
            val previous = TestDialogManager.setTestDialog { message ->
                check("Undo" in message && to in message) { message }
                Messages.OK
            }
            try {
                UndoManager.getInstance(project).undo(null)
                manager.commitAllDocuments()
            } finally { TestDialogManager.setTestDialog(previous) }
        }
        check(docs.mapValues { it.value.text }==expected)
        val restored = awaitIndex()
        check(restored.uses.count { it.key.name==from && it.key.owner=="Book" }==projectedCount) {
            "References after undo $to → $from at revision ${restored.revision}: "+
                restored.uses.groupingBy { it.key.owner+"."+it.key.name }.eachCount()
        }
    }

    // Rename twice without saving. In-place Kotlin editing rolls back a
    // tentative identifier before running the official RenameProcessor.
    renameFrom("Book.kt","val title","title","displayName",after,inline=true)
    val second = after.mapValues { it.value.replace("displayName","headline") }
    renameFrom("BookCard.vue","{{ book.displayName","displayName","headline",second)
    undoRename("headline","displayName",after)
    undoRename("displayName","title",before)
    println("[references] inline Kotlin → Vue → two undos passed")

    renameFrom("Reader.kt","book.title","title","displayName",after,inline=true)
    undoRename("displayName","title",before)
    println("[references] inline Kotlin usage → declaration and consumers, undo passed")

    val back = if (roundtrip) listOf("ReadSummary.kt" to "summary.title", "SummaryCard.vue" to "summary.title",
        "summary.ts" to "Book, \"title\"") else emptyList()
    // Exercise the shorter roadmap spelling as well as displayName. A
    // shorter key shifts every subsequent offset in a virtual document.
    val targetName = if (slots) "name" else "displayName"
    val expectedRename = after.mapValues { it.value.replace("displayName",targetName) }
    for ((name,expr) in listOf(
        "reader.js" to "book.title", "catalog.ts" to "preview.title",
        "BookCard.vue" to "props.book.title", "BookCard.vue" to "{{ book.title",
        "catalog.ts" to "book[\"title\"]", "catalog.ts" to "Volume, \"title\"",
        "catalog.ts" to "{ title }", "catalog.ts" to "book.title", "Book.kt" to "val title", "Reader.kt" to "book.title"
    ) + back + projected + nativeReads) {
        renameFrom(name,expr,"title",targetName,expectedRename)
        undoRename(targetName,"title",before)
        println("[references] $name $expr → Kotlin and all consumers, undo passed")
    }
    val fixed = readAction {
        val cls=(files.getValue("Book.kt") as KtFile).declarations.filterIsInstance<KtClass>().first { it.name=="Book" }
        cls.declarations.filterIsInstance<org.jetbrains.kotlin.psi.KtProperty>().first { it.name=="inventoryId" }
    }
    withContext(Dispatchers.EDT) {
        RenameProcessor(project,fixed,"stockId",false,false).apply { setPreviewUsages(false) }.run()
        manager.commitAllDocuments()
    }
    check("val stockId" in docs.getValue("Book.kt").text)
    check(ts.text==before.getValue("catalog.ts") && "book.code" in ts.text)
    println("[references] fixed JavaScript property name retained")
}

private suspend fun verifyNpmNavigation(project:Project, root:File) {
    val file=checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(root.resolve("src/Navigation.kt")))
    val doc=readAction { checkNotNull(FileDocumentManager.getInstance().getDocument(file)) }
    withContext(Dispatchers.EDT) {
        val editor=EditorFactory.getInstance().createEditor(doc,project)
        try {
            fun checkTargets(needle:String,destination:String,identifier:String,count:Int=1) {
                val at=doc.text.indexOf(needle).also { check(it>=0) }+if (needle.startsWith(".")) 2 else 1
                val targets=GotoDeclarationAction.findAllTargetElements(project,editor,at).orEmpty()
                val found=targets.filter { it.containingFile.name==destination && it.text==identifier }
                println("[references] $needle → "+targets.map { "${it.containingFile.name}@${it.textOffset}:${it.text.take(28)}" })
                check(found.map { it.textOffset }.distinct().size==count) { "Expected $count × $destination#$identifier" }
            }
            checkTargets("caption as","author.ts","original")
            checkTargets("bookTitle(\"Kotlin","author.ts","original")
            checkTargets("version()","index.d.ts","version")
            checkTargets("choice(\"sample","index.d.ts","choice",2)
            checkTargets(".headline","author.ts","headline")
            checkTargets(".edition","index.d.ts","edition")
            checkTargets(".publisher","publication.ts","publisher")
        } finally { EditorFactory.getInstance().releaseEditor(editor) }
    }
}
