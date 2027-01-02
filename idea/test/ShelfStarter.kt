@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
package dev.kjs.query

import com.intellij.codeInsight.completion.*
import com.intellij.codeInsight.navigation.actions.GotoDeclarationAction
import com.intellij.codeInsight.lookup.LookupElementPresentation
import com.intellij.ide.impl.OpenProjectTask
import com.intellij.ide.impl.ProjectUtil
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.openapi.project.ProjectManager
import com.intellij.ide.plugins.PluginManagerCore
import com.intellij.openapi.extensions.PluginId
import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.ModernApplicationStarter
import com.intellij.openapi.application.readAction
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.components.service
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.module.ModuleManager
import com.intellij.openapi.project.DumbService
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ModuleRootManager
import com.intellij.openapi.roots.OrderRootType
import com.intellij.openapi.roots.impl.libraries.LibraryEx
import com.intellij.openapi.roots.LibraryOrderEntry
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiManager
import kotlinx.coroutines.*
import org.jetbrains.kotlin.analysis.api.components.KaDiagnosticCheckerFilter
import org.jetbrains.kotlin.analysis.api.components.collectDiagnostics
import org.jetbrains.kotlin.analysis.api.diagnostics.KaSeverity
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.idea.base.platforms.KotlinJavaScriptLibraryKind
import org.jetbrains.kotlin.idea.facet.KotlinFacet
import org.jetbrains.kotlin.platform.js.JsPlatforms
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.analysis.api.expressions.expressionType
import org.jetbrains.kotlin.analysis.api.types.isMarkedNullable
import java.io.File
import kotlin.system.exitProcess

// This starter is compiled into the isolated test sandbox only. Nothing
// creates a facet or injects an endpoint here. The shipping importer must run.
class ShelfStarter : ModernApplicationStarter() {
    override suspend fun start(args: List<String>) {
        try {
            val root = File(args.last()).canonicalFile
            run {
                for (owner in listOf("org.jetbrains.kotlin.types.TypeCheckerState","org.jetbrains.kotlin.fir.resolve.ScopeUtilsKt",
                    "org.jetbrains.kotlin.diagnostics.AbstractKtDiagnosticWithParametersRenderer")) {
                    check(Class.forName(owner).declaredFields.none { it.name.startsWith("kjs_") }) { "Unexpected compiler patch: $owner" }
                }
                check(PluginManagerCore.getPlugin(PluginId.getId("com.IceCreamQAQ.KVUE.idea"))==null)
                check(PluginManagerCore.getPlugin(PluginId.getId("org.kvue.idea"))==null)
                println("[stock] no K2 overlay or KVUE IDEA plugin")
            }
            check(root.name.startsWith("shelf-") && !File(root, ".idea").exists())
            println("[shelf] importing clean project $root")
            check(PluginManagerCore.isDisabled(PluginId.getId("com.intellij.gradle")))
            val fromDisk=PluginManagerCore.getPlugin(PluginId.getId("dev.kjs.installed.tests"))!=null
            val project=openTestProject(root,fromDisk)
            val sync = project.service<ProjectSync>()
            if (System.getenv("KJS_TEST_MISSING")=="1") {
                withTimeout(60000) { while(sync.failure==null || sync.notice==null) delay(100) }
                val notification=checkNotNull(sync.notice)
                check("vue" in sync.failure.orEmpty() && "npm install" in sync.failure.orEmpty()) { sync.failure.orEmpty() }
                val manifest=root.resolve("package.json")
                val before=manifest.readText()
                notification.expire()
                val installed=root.resolve("node_modules/vue")
                check(!installed.exists() && manifest.readText()==before)
                check(root.parentFile.resolve("restore-vue").renameTo(installed))
                sync.start(root)
                withTimeout(10000) { while(sync.failure!=null) delay(50) }
                println("[shelf] dismissed missing dependency notice and restored Vue explicitly")
            }
            withTimeout(200_000) {
                while (sync.imported == null) {
                    check(sync.failure == null) { sync.failure.orEmpty() }
                    delay(250)
                }
            }
            println("[shelf] model received")
            withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
            check(sync.notice==null) { sync.notice?.content.orEmpty() }
            val model = checkNotNull(sync.imported)
            sync.client?.let { client ->
                check(client.projection.javaClass.classLoader === dev.evilkt.kmr.compiler.ProjectionScope::class.java.classLoader)
                println("[kmr] projection host loaded for " + root.name)
            }
            if (fromDisk) checkInstalledRuntime(project,root,model)
            // A model is available before reverse declaration generation
            // finishes. Wait for the current generation before disposing a
            // project that imports Kotlin from TypeScript.
            suspend fun reverseDeclarations(): File {
                withTimeout(200_000) {
                    while (sync.declarations == null) {
                        check(sync.failure == null) { sync.failure.orEmpty() }
                        delay(200)
                    }
                }
                return File(checkNotNull(sync.declarations))
            }
            if (root.name == "shelf-embedded") {
                verifyEmbedded(project,root,sync)
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root,".kjs/verified").writeText("OK")
                println("[embedded] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-language-a") {
                check(fromDisk)
                checkProjectLanguages(project,root) { owner,file,draft ->
                    val issues=errors(file)
                    check(issues.isEmpty()) { issues }
                    val fields=if (draft) listOf("_draft","title") else listOf("title")
                    verifyEditor(owner,file,"book.title",listOf("book.<caret>" to fields),"_draft")
                    check(errors(file).isEmpty())
                }
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root,".kjs/verified").writeText("OK")
                println("[language] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-diagnostics") {
                verifyProjectionDiagnostics(project,root)
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[diagnostics] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-coroutines") {
                val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/Main.kt")))
                val file = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                val initial = errors(file)
                check(initial.isEmpty()) { initial }
                val target = "val title: String = first.await().title"
                val fields = listOf("author","id","title")
                verifyEditor(project,file,target,listOf(
                    "val title = first.await().<caret>" to fields,
                    "val title = fetchBook(1.0).await().<caret>" to fields,
                    "val title = fetchBook(1.0).await().author.<caret>" to listOf("name"),
                    "onBook { save(it); it.<caret> }\n    val title = \"ok\"" to fields
                ),"email",mapOf("id" to "Double","title" to "String","name" to "String"))
                verifyEditor(project,file,target,listOf("val title = first.<caret>" to listOf("await","then","catch","finally")),
                    subset=true,nativeCompletion=true,absent=setOf("id","title"))
                val manager = PsiDocumentManager.getInstance(project)
                val doc = readAction { checkNotNull(manager.getDocument(file)) }
                val clean = doc.text
                suspend fun replace(text:String) = withContext(Dispatchers.EDT) {
                    WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
                    manager.commitDocument(doc)
                }
                try {
                    replace(clean+"""
                        fun fail() {
                            val book = fetchBook(1.0).await()
                            book.id = 3.0
                            onBook { save(it); it.email }
                            fetchBook(false)
                        }
                    """.trimIndent())
                    val issues=errors(file)
                    println("[coroutines] " + issues)
                    check(issues.size==4 && issues.any { "ILLEGAL_SUSPEND_FUNCTION_CALL" in it && "await" in it } &&
                        issues.any { "VAL_REASSIGNMENT" in it } && issues.any { "UNRESOLVED_REFERENCE on email" in it } &&
                        issues.any { "false" in it && ("TS2345" in it || "ARGUMENT_TYPE_MISMATCH" in it) })
                    replace(clean+"""
                        fun valid() {
                            val pending: Promise<String> = fetchBook(1.0).then(::save)
                            onBook(::save)
                            onBook { save(it) }
                            onBook { println(it.title) }
                        }
                    """.trimIndent())
                    check(errors(file).isEmpty()) { errors(file) }
                    val warnings = readAction {
                        analyze(file) {
                            file.collectDiagnostics(KaDiagnosticCheckerFilter.EXTENDED_AND_COMMON_CHECKERS)
                                .filter { it.factoryName=="KJS_IGNORED_PROMISE" }.map { it.psi.text }
                        }
                    }
                    check(warnings.toSet()==setOf("::save","{ save(it) }")) { warnings }
                } finally { replace(clean) }
                check(errors(file).isEmpty())
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[coroutines] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-collections") {
                val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/Main.kt")))
                val file = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                val initial = errors(file)
                check(initial.isEmpty()) { initial }
                val target = "val title: String = current.title"
                verifyEditor(project,file,target,listOf(
                    "val title = current.<caret>" to listOf("id","title"),
                    "val title = catalog[\"kt\"]!!.<caret>" to listOf("id","title"),
                    "val title = archive[\"js\"]!!.<caret>" to listOf("id","title")
                ),"email",mapOf("id" to "Double","title" to "String"))
                verifyEditor(project,file,target,listOf(
                    "val title = catalog.<caret>" to listOf("get","set","delete","has","size","clear")
                ),subset=true,nativeCompletion=true)
                verifyEditor(project,file,target,listOf(
                    "val title = featured.<caret>" to listOf("has","size")
                ),subset=true,nativeCompletion=true,absent=setOf("add","delete","clear"))
                val manager = PsiDocumentManager.getInstance(project)
                val doc = readAction { checkNotNull(manager.getDocument(file)) }
                val clean = doc.text
                suspend fun replace(text:String) = withContext(Dispatchers.EDT) {
                    WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
                    manager.commitDocument(doc)
                }
                try {
                    replace(clean.replace("return catalog","""
                        featured.add("bad")
                        addToShelf(mapOf("kt" to 1.0), tags)
                        catalog[3] = current
                        current.id = 0.0
                        return catalog
                    """.trimIndent()))
                    val issues=errors(file)
                    println("[collections] " + issues)
                    check(issues.size==4 && issues.any { "UNRESOLVED_REFERENCE on add" in it } &&
                        issues.any { "ReadonlyMap" in it && "TS2345" in it } &&
                        issues.any { "ARGUMENT_TYPE_MISMATCH" in it && "String" in it } &&
                        issues.any { "VAL_REASSIGNMENT" in it })
                } finally { replace(clean) }
                check(errors(file).isEmpty())
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[collections] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-store") {
                verifyStore(project,root,sync)
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[store] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-references") {
                verifySourceReferences(project,root,sync)
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[references] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-overlay") {
                val file = root.resolve("src/HeaderTitle.kt")
                val expected = file.readText().indexOf("noSuchTitle")
                check(expected >= 0)
                println("[overlay] IDEA ready")
                withTimeout(180_000) {
                    while (true) {
                        val matched = withContext(Dispatchers.EDT) {
                            val editor = FileEditorManager.getInstance(project).selectedTextEditor ?: return@withContext false
                            val selected = FileDocumentManager.getInstance().getFile(editor.document) ?: return@withContext false
                            val offset = editor.caretModel.offset
                            if (selected.path != file.path || offset != expected) return@withContext false
                            val line = editor.document.getLineNumber(offset)
                            println("[overlay] selected " + selected.name + ":" + (line+1) + ":" +
                                (offset-editor.document.getLineStartOffset(line)+1))
                            true
                        }
                        if (matched) break
                        delay(100)
                    }
                }
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                exitProcess(0)
            }
            if (root.name in setOf("shelf-query","shelf-directory")) {
                suspend fun source(name: String): KtFile {
                    val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/$name.kt")))
                    return readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                }
                val query = source("Query")
                val initial = errors(query)
                check(initial.isEmpty()) { initial }
                val original = readAction { query.text }
                val prefix = "import dev.kjs.tables.*\nimport dev.kjs.npm.vue.capitalize\nfun probe() { "
                fun code(body: String) = "$prefix$body }"
                verifyEditor(project,query,original,listOf(
                    code("""query("users",arrayOf("id","name"))[0].<caret>""") to listOf("id","name"),
                    code("""query("users",arrayOf("email","active"))[0].<caret>""") to listOf("active","email"),
                    code("""query("orders",arrayOf("id","total_cents"))[0].<caret>""") to listOf("id","total_cents"),
                    code("""inspect("s").<caret>""") to listOf("size","text"),
                    code("""signals("save").<caret>""") to listOf("offSave","onSave"),
                    code("""signals("archive").<caret>""") to listOf("offArchive","onArchive"),
                    code("""named("editorOnly",42.0).<caret>""") to listOf("editorOnly"),
                    code("""select("users",arrayOf("id","name")) { it.<caret> }""") to listOf("id","name"),
                    code("""select("users",arrayOf("email","active")) { it.<caret> }""") to listOf("active","email"),
                    code("""formatter("!").<caret>""") to listOf("label","prefix","wrap")
                ))
                val manager = PsiDocumentManager.getInstance(project)
                val doc = readAction { checkNotNull(manager.getDocument(query)) }
                suspend fun edit(source: String) = withContext(Dispatchers.EDT) {
                    WriteCommandAction.runWriteCommandAction(project) { doc.setText(source) }
                    manager.commitDocument(doc)
                }
                try {
                    for ((expr,issue) in listOf(
                        """query("users",arrayOf("id","name"))[0].email""" to "UNRESOLVED_REFERENCE on email",
                        """query("users",arrayOf("typo"))""" to "typo",
                        """inspect(4.0).text""" to "UNRESOLVED_REFERENCE on text",
                        """named("other",42.0).editorOnly""" to "UNRESOLVED_REFERENCE on editorOnly",
                        "convert(true)" to "TS2769",
                        """signals("archive").onSave""" to "UNRESOLVED_REFERENCE on onSave",
                        """select("users",arrayOf("id","name")) { it.email }""" to "UNRESOLVED_REFERENCE on email",
                        """formatter("!").label(false)""" to "TS2345",
                        "capitalize(42.0)" to "TS2345")) {
                        edit(code(expr))
                        val issues = errors(query)
                        check(issues.any { issue in it }) { "$expr $issues" }
                    }
                } finally { edit(original) }
                check(errors(query).isEmpty())
                if (root.name == "shelf-directory") {
                    val file = source("Directory")
                    val issues = errors(file)
                    check(issues.isEmpty()) { issues }
                    verifyEditor(project,file,"user.name",listOf("user.<caret>" to listOf("id","name")),"email")
                    check(errors(file).isEmpty())
                }
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[query] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-bindings") {
                verifyBindingExports(project,root,sync)
                val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/App.kt")))
                val file = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                val initial = errors(file)
                check(initial.isEmpty()) { initial }
                val call = "holder.value(book = findBook(2.0), disabled = false, onSelect = { book -> selected = book.title })"
                val manager = PsiDocumentManager.getInstance(project)
                val doc = readAction { checkNotNull(manager.getDocument(file)) }
                val original = doc.text
                suspend fun edit(text: String) = withContext(Dispatchers.EDT) {
                    WriteCommandAction.runWriteCommandAction(project) { doc.setText(original.replace(call,text)) }
                    manager.commitDocument(doc)
                }
                verifyEditor(project,file,"`components/BookCard.vue`.default",listOf(
                    "`components/BookCard.vue`.<caret>" to listOf("default")
                ))
                verifyEditor(project,file,call,listOf(
                    "holder.value(<caret>)" to listOf("book","disabled","onSelect"),
                    "holder.value(book=findBook(1.0), <caret>)" to listOf("disabled","onSelect")
                ))
                verifyEditor(project,file,call,listOf(
                    "holder.value.<caret>" to listOf("invoke"),
                    "holder.value(book = findBook(2.0), onSelect = { it.<caret> })" to listOf("author","id","title"),
                    "holder.value(book = findBook(2.0), onSelect = { book -> selected = book.<caret> })" to listOf("author","id","title"),
                    "getCard()(book = findBook(2.0), onSelect = { book -> selected = book.<caret> })" to listOf("author","id","title")
                ))
                try {
                    for ((expr,expected) in listOf(
                        "holder.value()" to "book",
                        "holder.value(book=findBook(2.0),disabled=1)" to "Boolean",
                        "holder.value(book=findBook(2.0),onSelect={ it.email })" to "email"
                    )) {
                        edit(expr)
                        val issues = errors(file)
                        println("[bindings] $issues")
                        check(issues.any { expected in it })
                    }
                } finally { edit(call) }
                check(errors(file).isEmpty())
                val entry = reverseDeclarations()
                val adapter = entry.parentFile.resolve("kt/src/App.d.kt.ts")
                val implementation = entry.parentFile.resolve("kotlin_cards/cards/App.export.d.mts")
                check("App.export.mjs" in entry.readText() && "App.export.mjs" in adapter.readText())
                check("function bookshelf(" in implementation.readText())
                println("[bindings] reverse declarations and App.kt adapter ready")
                verifyUnsavedContracts(project,root,sync,file,entry,call)
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[bindings] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-klib") {
                val client = checkNotNull(sync.client)
                check(model.libraries.size == 4 && model.libraries.count { it.name == "dev.kjs.runtime.klib" } == 1)
                check(model.manifests.size == 2 && model.processors.isEmpty() && model.compilerPlugins.isEmpty())
                for (name in listOf("records", "lookup")) {
                    val pkg = root.resolve("node_modules/@kjs-example/$name")
                    check(pkg.walkTopDown().filter { it.isFile }.map { it.relativeTo(pkg).path }.toSet() ==
                        setOf("package.json", "dist/$name.klib"))
                    check(pkg.resolve("dist/$name.klib").canonicalFile in model.libraries.map { it.canonicalFile })
                }
                check(root.resolve(".kjs-idea").walkTopDown().none { it.isFile && it.extension in setOf("kt","ts","mts") })
                val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/Consumer.kt")))
                val file = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                verifyKlib(project, file)
                verifyCarrier(project, file)
                check(client === sync.client) { "Unsaved edits restarted the KLIB session" }
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[klib] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-types") {
                val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root, "src/Types.kt")))
                val file = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                val initial = errors(file)
                check(initial.isEmpty()) { initial }
                val client = checkNotNull(sync.client)
                val source = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root, "src/Editor.kt")))
                val editorFile = readAction { PsiManager.getInstance(project).findFile(source) as KtFile }
                val start = client.projection.expandedMemberCount
                verifyGenerics(project, editorFile)
                check(client.projection.expandedMemberCount == start) { "Vue completion forced an unrelated member" }
                verifyEditor(project, file, "val title: String = describe(summary)", listOf(
                    """val title = describe(record("<caret>" to ""))""" to listOf("address", "name"),
                    """val title = describe(record("name" to "Ada", "<caret>" to ""))""" to listOf("address"),
                    """val title = describe(record("address" to record("<caret>" to "")))""" to listOf("town", "zip"),
                    """val title = annotatedTown(record("address" to record("<caret>" to "")))""" to listOf("town", "zip"),
                    "val title = summary.<caret>" to listOf("address", "name")
                ))
                verifyEditor(project, file, "val caption: String = title.value", listOf(
                    "val caption = title.<caret>" to listOf("effect", "value"),
                    "val caption = alias.<caret>" to listOf("value")
                ), expectedTypes = mapOf("effect" to "TS object", "value" to "String"))
                verifyEditor(project, file, "val name: String = root.child.child.name", listOf(
                    "val name = root.child.child.<caret>" to listOf("name", "child", "greet").sorted()
                ))
                verifyEditor(project, file, "val name: String = rows[0].name", listOf(
                    "val name = rows[0].<caret>" to listOf("name")
                ), "age")
                val before = client.projection.expandedMemberCount
                verifyEditor(project, file, "val name: String = rows[0].name", listOf(
                    "val name = wide().<caret>" to ((0 until 500).map { "child$it" } + "name").sorted()
                ))
                check(client.projection.expandedMemberCount == before) { "Wide completion forced member types" }
                verifyEditor(project, file, "val name: String = rows[0].name", listOf(
                    "val name = wide().child469.<caret>" to listOf("id")
                ))
                check(client.projection.expandedMemberCount == before + 1)
                check(client === sync.client)
                verifyPolicies(project, sync, root)
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[type-system] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-jso") {
                check(sync.client != null && model.processors.isEmpty() && model.compilerPlugins.isEmpty())
                check(model.libraries.any { it.path.contains("node_modules/@icecreamqaq/kvue/klib/kvue-runtime-js-") })
                check(!File(root, ".kjs-idea/kotlin/bindings/Shapes.kt").exists())
                val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root, "src/Profile.kt")))
                val file = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                val initial = errors(file)
                println("[jso] source diagnostics: $initial")
                check(initial.isEmpty()) { initial }
                val first = sync.client
                verifyEditor(project, file, "val code: String = user.address.postal.code", listOf(
                    "val code = user.<caret>" to listOf("active", "address", "count", "name"),
                    "val code = user.address.<caret>" to listOf("city", "postal"),
                    "val code = user.address.postal.<caret>" to listOf("code", "verified"),
                    """val code = jso("address" to jso("zip" to "X")).address.<caret>""" to listOf("zip"),
                    """val code = jso("address" to jso("code" to "X")).address.<caret>""" to listOf("code"),
                ), "code", mapOf("name" to "String", "active" to "Boolean", "count" to "Int",
                    "address" to "{ city, postal }", "city" to "String", "postal" to "{ code, verified }",
                    "code" to "String", "verified" to "Boolean", "zip" to "String"))
                verifyEditor(project, file, "return stats.today.count", listOf(
                    "return stats.today.<caret>" to listOf("count")
                ))
                verifyWrites(project, file)
                val local = root.parentFile.resolve("native-bridge/klib/bridge.klib").canonicalFile
                check(model.libraries.any { it.canonicalFile == local }) { model.libraries }
                check(model.inputs.any { it.canonicalFile == local }) { model.inputs }
                val handle = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/Native.kt")))
                val native = readAction { PsiManager.getInstance(project).findFile(handle) as KtFile }
                verifyNativeView(project,native)
                check(sync.client === first) { "Unsaved edits restarted the TS service" }
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[jso] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-environments") {
                val cliName = if (System.getenv("KJS_TEST_SECONDARY")=="1") "app" else "cli"
                check(sync.environments.toSet() == setOf("shared", cliName, "web", "server"))
                check(sync.variants.toSet()==setOf("web","server") && sync.selectedEnvironment=="web")
                check(sync.imported?.name==if(cliName=="app") "app" else "web")
                readAction {
                    val modules = ModuleManager.getInstance(project).modules.filter { KotlinFacet.get(it) != null }
                    check(modules.size == 3) { modules.map { it.name } }
                    for (module in modules) {
                        val rm = ModuleRootManager.getInstance(module)
                        val libs = rm.orderEntries.filterIsInstance<LibraryOrderEntry>().mapNotNull { it.libraryName }
                        println("[environments] ${module.name}: $libs")
                        check(libs.any { "kotlin-dom" in it } == rm.sourceRoots.any { it.name == "web" })
                    }
                }
                for (path in listOf("shared/Message.kt", "cli/Main.kt", "web/Web.kt")) {
                    val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root, path)))
                    val psi = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                    val problems = errors(psi)
                    println("[environments] $path: $problems")
                    check(problems.isEmpty()) { problems }
                }
                val current=root.resolve("web/Current.kt")
                val saved=current.readText()
                val vf=checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(current))
                val file=readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                val psi=PsiDocumentManager.getInstance(project)
                val doc=readAction { checkNotNull(psi.getDocument(file)) }
                val draft=saved+"\nfun unsaved() = 42\n"
                withContext(Dispatchers.EDT) {
                    WriteCommandAction.runWriteCommandAction(project) { doc.setText(draft) }
                    psi.commitDocument(doc)
                }
                val factory=EnvironmentWidgetFactory()
                check(factory.isAvailable(project))
                val widget=factory.createWidget(project)
                suspend fun checkVariant(name:String,member:String,absent:String) {
                    withTimeout(120_000) {
                        while (sync.selectedEnvironment!=name) {
                            check(sync.failure==null) { sync.failure.orEmpty() }
                            delay(100)
                        }
                    }
                    withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
                    check((widget.getPresentation() as com.intellij.openapi.wm.StatusBarWidget.TextPresentation).getText().endsWith(name))
                    val problems=errors(file)
                    println("[environments] $name diagnostics: $problems")
                    if(name=="web") check(problems.isEmpty()) { problems }
                    else check(problems.any { "UNRESOLVED_REFERENCE on title" in it }) { problems }
                    verifyEditor(project,file,"hostInfo.title",listOf("hostInfo.<caret>" to listOf(member)),
                        subset=true,nativeCompletion=true,absent=setOf(absent))
                    readAction {
                        val modules=ModuleManager.getInstance(project).modules.filter { KotlinFacet.get(it)!=null }
                        check(modules.size==3) { modules.map { it.name } }
                        val module=modules.single { ModuleRootManager.getInstance(it).sourceRoots.any { r->r.name=="web" } }
                        val libraries=ModuleRootManager.getInstance(module).orderEntries.filterIsInstance<LibraryOrderEntry>()
                        check(libraries.any { it.libraryName?.contains("kotlin-dom")==true } == (name=="web"))
                        check(doc.text==draft && current.readText()==saved)
                        check(com.intellij.ide.util.PropertiesComponent.getInstance(project).getValue("kjs.selectedEnvironment")==name)
                    }
                }
                checkVariant("web","title","version")
                withContext(Dispatchers.EDT) { sync.selectEnvironment("server") }
                checkVariant("server","version","title")
                withContext(Dispatchers.EDT) {
                    sync.selectEnvironment("web")
                    sync.selectEnvironment("server")
                    sync.selectEnvironment("web")
                }
                checkVariant("web","title","version")
                widget.dispose()
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[environments] PASS")
                exitProcess(0)
            }
            val installed = root.resolve("node_modules/@icecreamqaq/kvue").canonicalFile
            val editorDemo=System.getenv("KJS_TEST_EDITOR")=="1"
            val editorManifest=root.resolve("editor/package.json").canonicalFile
            if (editorDemo) check(model.manifests.any { it.canonicalFile==editorManifest })
            val dependencies=model.manifests.filterNot { editorDemo && it.canonicalFile==editorManifest }
            check(dependencies.single().canonicalFile == installed.resolve("package.json"))
            check(model.libraries.size == 5 && model.processors.size == 5 && model.compilerPlugins.size == 2)
            check(model.libraries.count { it.name == "dev.kjs.runtime.klib" } == 1)
            check((dependencies + model.libraries.drop(1).filterNot { it.name == "dev.kjs.runtime.klib" } + model.processors + model.compilerPlugins)
                .all { it.isFile && it.canonicalFile.startsWith(installed) })
            println("[shelf] npm package verified, 3 JS KLIBs, 5 KSP and 2 compiler classpath entries")
            readAction {
                val module = ModuleManager.getInstance(project).modules.single { m ->
                    model.root in ModuleRootManager.getInstance(m).contentRoots
                }
                val settings = checkNotNull(KotlinFacet.get(module)).configuration.settings
                check(settings.targetPlatform == JsPlatforms.defaultJsPlatform)
                val roots = ModuleRootManager.getInstance(module)
                val libraries = roots.orderEntries.filterIsInstance<LibraryOrderEntry>()
                    .mapNotNull { it.library as? LibraryEx }.filter { it.name?.startsWith(PREFIX) == true }
                check(libraries.size == 5 && libraries.all { it.kind == KotlinJavaScriptLibraryKind })
                val urls = libraries.map { it.getUrls(OrderRootType.CLASSES).single() }.toSet()
                check(urls == model.libraries.map { VfsUtil.getUrlForLibraryRoot(it) }.toSet()) {
                    "IDE library roots differ from the npm import model: $urls"
                }
                check(roots.sourceRoots.toSet().containsAll(model.sources))
                println("[shelf] Kotlin/JS ${module.name}, ${roots.sourceRoots.toList()}, ${libraries.map { it.name }}")
            }
            val ktFiles = File(root, "src").listFiles()!!.filter { it.extension == "kt" }
            check(ktFiles.size == 7)
            val files = ktFiles.associate { path ->
                val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(path))
                val psi = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
                path.name to psi
            }
            if (fromDisk) checkInstalledNavigation(project,files)
            if (editorDemo) {
                verifyEditorPlugin(project,root,sync,files)
                reverseDeclarations()
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[editor] PASS")
                exitProcess(0)
            }
            for ((name, file) in files) {
                val errors = errors(file)
                println("[shelf] $name errors: $errors")
                check(errors.isEmpty()) { "$name: $errors" }
            }
            check("typescript" !in root.resolve("kotlin.json").readText())
            val bindings = root.resolve(".kjs-idea/kotlin/bindings").walkTopDown().filter { it.extension == "kt" }
                .joinToString("\n") { it.readText() }
            check("package npm.vue" in bindings && "package local.catalog" in bindings)
            check("fun capitalize(" in bindings && "fun ref(" !in bindings)
            val cover = files.getValue("BookCover.kt")
            verifyEditor(project,cover,"import npm.vue.capitalize",listOf(
                "import local.catalog.<caret>" to listOf("findBook","reading","select"),
                "import local.readingStatus.<caret>" to listOf("statusLabel"),
                "import local.extra.<caret>" to listOf("additional"),
            ))
            verifyEditor(project,cover,"import npm.vue.capitalize",listOf(
                "import npm.vue.<caret>" to listOf("capitalize","computed","ref","watch")
            ), subset = true)
            val manager = PsiDocumentManager.getInstance(project)
            val doc = readAction { checkNotNull(manager.getDocument(cover)) }
            val original = doc.text
            suspend fun editCover(text: String) = withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
                manager.commitDocument(doc)
            }
            try {
                val aliased = original.replace("npm.vue.capitalize","npm.vue.capitalize as titleCase")
                    .replace("capitalize(it)","titleCase(it)")
                editCover(aliased)
                check(errors(cover).isEmpty())
                editCover(aliased.replace("titleCase(it)","titleCase(42.0)"))
                val issues = errors(cover)
                check(issues.any { "TS2345" in it }) { issues }
                println("[shelf] aliased npm import rejected a number: $issues")
            } finally { editCover(original) }
            val shelf = files.getValue("Shelf.kt")
            val shelfDoc = readAction { checkNotNull(manager.getDocument(shelf)) }
            val savedShelf = shelfDoc.text
            suspend fun editShelf(text: String) = withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { shelfDoc.setText(text) }
                manager.commitDocument(shelfDoc)
            }
            try {
                editShelf(savedShelf.replace("statusLabel(pages.getValue(key)", "statusLabel(\"bad\""))
                val jsErrors = errors(shelf)
                check(jsErrors.any { "TS2345" in it && "bad" in it }) { jsErrors }
                println("[shelf] JSDoc rejected a string: $jsErrors")
            } finally { editShelf(savedShelf) }
            verifyEditor(project, files.getValue("BookCard.kt"), "h2(book.title)", listOf(
                "h2(book.<caret>)" to listOf("author", "initial", "key", "pages", "subtitle", "title"),
                "h2(reading(bookKey).<caret>)" to listOf("current", "progress", "save"),
            ))
            verifyEditor(project, files.getValue("Shelf.kt"), "select(arrayOf(\"key\")) { book -> book.key }", listOf(
                "select(arrayOf(\"key\", \"title\")) { book -> book.<caret> }" to listOf("key", "title"),
                "select(arrayOf(\"key\", \"author\")) { book -> book.<caret> }" to listOf("author", "key"),
            ), "author")
            checkCallHints(shelf,"select")
            verifyEditor(project,shelf,"select(arrayOf(\"key\"))",listOf(
                "select(arrayOf(\"<caret>\"))" to listOf("key","title","author","pages")
            ),subset=true)
            suspend fun shelfDeclarations():String {
                val entry=reverseDeclarations()
                check("kotlin_shelf/shelf/App.export.mjs" in entry.readText())
                return entry.parentFile.resolve("kotlin_shelf/shelf/App.export.d.mts").readText()
            }
            // The completion probes above temporarily add imports. Measure the
            // body-only save against their settled model, even on a slow host.
            awaitSettledImports(sync)
            val dts = shelfDeclarations()
            check("function percentage(" in dts && "function bookshelf(" in dts)
            println("[shelf] reverse declarations ready")
            val first = checkNotNull(sync.client)
            val skipped = sync.skippedSyncs
            val header = files.getValue("ShelfHeader.kt").virtualFile
            val newHeader = File(root, "src/ShelfHeader.kt").readText().replace("\"私人阅读空间\"", "\"reading\".uppercase()")
            withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { VfsUtil.saveText(header, newHeader) }
            }
            withTimeout(25_000) {
                while (sync.skippedSyncs == skipped || sync.syncing) {
                    check(sync.failure == null && sync.client === first)
                    delay(250)
                }
            }
            check(sync.client === first)
            println("[shelf] body-only save kept the same worker")
            val api = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root, "src/catalog.ts")))
            val expanded = File(api.path).readText().replace("interface Book {", "interface Book {\n  edition: number")
                .replace("{ key: ", "{ edition: 1, key: ")
            withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { VfsUtil.saveText(api, expanded) }
            }
            withTimeout(180_000) {
                while (sync.client === first || sync.client == null) {
                    check(sync.failure == null) { sync.failure.orEmpty() }
                    delay(250)
                }
            }
            withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
            verifyEditor(project, files.getValue("BookCard.kt"), "h2(book.title)", listOf(
                "h2(book.<caret>)" to listOf("author", "edition", "initial", "key", "pages", "subtitle", "title")
            ))
            readAction {
                val roots = ModuleRootManager.getInstance(ModuleManager.getInstance(project).modules.single())
                check(roots.orderEntries.filterIsInstance<LibraryOrderEntry>().count { it.libraryName?.startsWith(PREFIX) == true } == 5)
                check(roots.sourceRoots.size == 2)
            }
            println("[shelf] saved TS API refresh passed without duplicate roots or libraries")
            suspend fun waitForBindings(previous: Inference?) {
                withTimeout(65_000) {
                    while (sync.client === previous || sync.client == null) {
                        check(sync.failure == null) { sync.failure.orEmpty() }
                        delay(250)
                    }
                }
                withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
            }
            val before = sync.client
            val inserted=verifyAutoImport(project,cover)
            waitForBindings(before)
            check(errors(cover).isEmpty())
            check("import npm.vue.ref" in inserted && "ref(0).value" in inserted)
            val withRef=sync.client
            val pending = original.replace("import npm.vue.capitalize",
                "import npm.vue.capitalize\nimport npm.vue.ref as stateOf\nimport npm.vue.watch\nimport local.extra.additional") +
                "\nprivate fun preview(): Int = stateOf(42).value\nprivate fun jsValue(): Double = additional()\n"
            editCover(pending)
            waitForBindings(withRef)
            val fresh = sync.client
            val extraErrors = errors(cover)
            check(extraErrors.isEmpty()) { extraErrors }
            checkCallHints(cover,"stateOf")
            verifyEditor(project,cover,"stateOf(42).value",listOf("stateOf(42).<caret>" to listOf("value")))
            check(root.resolve("src/BookCover.kt").readText() == original)
            editCover(original)
            waitForBindings(fresh)
            check(errors(cover).isEmpty())
            check("function bookshelf(" in shelfDeclarations())
            println("[shelf] unsaved npm and local imports resolved, checked and reverted without writing Kotlin")
            if (fromDisk && model.runtime.protocol!=null) {
                checkImportUndo(sync,root,pending,original,::editCover)
                check("function bookshelf(" in shelfDeclarations())
                check(root.resolve("src/BookCover.kt").readText()==original)
                println("[installed] undo during import retained working TypeScript declarations")
                checkRuntimeReplacement(sync,root)
            }
            withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
            if (fromDisk) verifyUnrelatedProject(root.parentFile)
            File(root, ".kjs/verified").writeText("OK")
            println("[shelf] PASS")
            exitProcess(0)
        } catch (t: Throwable) {
            t.printStackTrace()
            exitProcess(1)
        }
    }

    private suspend fun verifyUnsavedContracts(project:Project,root:File,sync:ProjectSync,file:KtFile,entry:File,call:String) {
        val manager=PsiDocumentManager.getInstance(project)
        val contract=entry.parentFile.walkTopDown().single { it.name=="Views.export.d.mts" }
        fun doc(f:File)=checkNotNull(FileDocumentManager.getInstance().getDocument(checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(f))))
        val draft=readAction { doc(File(root,"src/Views.kt")) }
        val declaration=readAction { doc(contract) }
        val saved=draft.text
        check("const makeCard: <T>" in declaration.text) { declaration.text }
        suspend fun viewChange(source:String, name:String?) {
            withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { draft.setText(source) }
                PsiDocumentManager.getInstance(project).commitDocument(draft)
            }
            withTimeout(20_000) {
                while (true) {
                    check(sync.projections.failure==null) { sync.projections.failure.orEmpty() }
                    val content=declaration.text
                    if (("const makeCard:" in content)==(name=="makeCard") &&
                        ("const newCard:" in content)==(name=="newCard")) break
                    delay(100)
                }
            }
            check("const newCard:" !in contract.readText())
            check("class CardView" in declaration.text)
        }
        viewChange(saved.replace("makeCard","newCard"),"newCard")
        withTimeout(10_000) { while(sync.live.completed!=sync.live.requested && sync.live.failure==null) delay(100) }
        check(sync.live.failure==null) { sync.live.failure.orEmpty() }
        viewChange(saved.replace("@View(\"makeCard\") ",""),null)
        viewChange(saved,"makeCard")
        println("[bindings] PASS unsaved public view add, change and delete")
        val component=File(root,"src/components/BookCard.vue")
        val raw=readAction { doc(component) }
        val originalSfc=raw.text
        suspend fun overlay(text:String) {
            val before=checkNotNull(sync.client)
            withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { raw.setText(text) }
                manager.commitDocument(raw)
            }
            withTimeout(45_000) {
                while(sync.client==null || sync.client===before || sync.syncing || sync.declarations==null) {
                    check(sync.failure==null) { sync.failure.orEmpty() }
                    delay(100)
                }
            }
            check(component.readText()==originalSfc)
            val issues=errors(file)
            check(issues.isEmpty()) { issues }
        }
        overlay(originalSfc.replace("disabled?: boolean","disabled?: boolean, compact?: boolean"))
        verifyEditor(project,file,call,listOf("holder.value(<caret>)" to listOf("book","compact","disabled","onSelect")))
        overlay(originalSfc)
        verifyEditor(project,file,call,listOf("holder.value(<caret>)" to listOf("book","disabled","onSelect")))
        println("[bindings] PASS unsaved component contract and restoration")
    }

    private suspend fun verifyBindingExports(project: Project, root: File, sync: ProjectSync) {
        verifyStructuralInputs(project,root)
        val vf=checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/Badge.kt")))
        val badge=readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
        val issues=errors(badge)
        check(issues.isEmpty()) { issues }
        verifyEditor(project,badge,"item.name",listOf("item.<caret>" to listOf("name")),
            "missing",subset=true,nativeCompletion=true)
        verifyEditor(project,badge,"selected.name",listOf("selected.<caret>" to listOf("name")),
            subset=true,nativeCompletion=true)
        verifyEditor(project,badge,"person.name",listOf("person.<caret>" to listOf("name")),
            subset=true,nativeCompletion=true)
        verifyEditor(project,badge,".done()",listOf(".<caret>" to listOf("done")),subset=true,nativeCompletion=true)
        readAction {
            val bindings=File(root,".kjs-idea/kotlin/bindings").listFiles()!!
            check(bindings.none { "class BadgeScope" in it.readText() || "class BadgeNode" in it.readText() })
            val bridge=bindings.single { it.name.startsWith("Npm_") && "sample-controls" in it.readText() }
            val psi=PsiManager.getInstance(project).findFile(checkNotNull(LocalFileSystem.getInstance().findFileByIoFile(bridge))) as KtFile
            val entry=psi.declarations.filterIsInstance<org.jetbrains.kotlin.psi.KtNamedDeclaration>().single { it.name=="Badge" }
            check(sync.references.generated(entry).orEmpty().any { it.containingFile.virtualFile.path.endsWith("/sample-controls/index.d.ts") })
        }
        val badgeDocument = readAction { checkNotNull(PsiDocumentManager.getInstance(project).getDocument(badge)) }
        val validBadge = badgeDocument.text
        suspend fun editBadge(source: String) = withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) { badgeDocument.setText(source) }
            PsiDocumentManager.getInstance(project).commitDocument(badgeDocument)
        }
        try {
            editBadge(validBadge.replace("present(\"dark\")","present(\"invalid\")"))
            val rejected = errors(badge)
            check(rejected.any { "TS2345" in it && "tone" in it }) { rejected }
            editBadge(validBadge.replace("slots.cell { person -> trace+=\"C\"; person.name }", ""))
            val missing = errors(badge)
            check(missing.any { it.contains("missing required input 'detail'",ignoreCase=true) }) { missing }
            editBadge(validBadge.replace("person.name", "person.missing"))
            val member = errors(badge)
            check(member.any { it.contains("missing") && it.contains("UNRESOLVED_REFERENCE") }) { member }
            editBadge(validBadge.replace("RowsView.ref<Person>()","RowsView.ref<String>()"))
            val incompatible = errors(badge)
            check(incompatible.any { "ARGUMENT_TYPE_MISMATCH" in it && "Ref" in it }) { incompatible }
            editBadge(validBadge.replace("badge(model=label)", "badge(model=shelf.title)"))
            val setter = errors(badge)
            check(setter.any { it.contains("inaccessible setter",ignoreCase=true) }) { setter }
            editBadge(validBadge.replace("badge(model=label)", "badge<String>()"))
            val absent = errors(badge)
            check(absent.any { it.contains("missing required input",ignoreCase=true) }) { absent }
        } finally { editBadge(validBadge) }
        check(errors(badge).isEmpty())
        println("[bindings] PASS optional input aliases, diagnostics and recovery")
        println("[bindings] PASS virtual DSL, sample-controls and declaration navigation")
        val npmFile = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/Npm.kt")))
        val npm = readAction { PsiManager.getInstance(project).findFile(npmFile) as KtFile }
        val npmIssues = errors(npm)
        check(npmIssues.isEmpty()) { npmIssues }
        verifyEditor(project,npm,"alias.prefix",listOf("alias.<caret>" to listOf("prefix","invoke")),subset=true)
        verifyEditor(project,npm,"Other(text=\"!\", total=pass(2))",listOf(
            "Other(text=\"!\", <caret>)" to listOf("mode","total")
        ),expectedTypes=mapOf("mode" to "\"compact\" | \"full\" (optional)","total" to "Int | Double (optional)"),subset=true)
        verifyEditor(project,npm,"it.name",listOf("it.<caret>" to listOf("name")),"price",subset=true,nativeCompletion=true,absent=setOf("price"))
        val doc = readAction { checkNotNull(PsiDocumentManager.getInstance(project).getDocument(npm)) }
        val source = doc.text
        suspend fun amount(arg: String) = withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) { doc.setText(source.replace("total=pass(2)", "total=$arg")) }
            PsiDocumentManager.getInstance(project).commitDocument(doc)
        }
        try {
            amount("2L")
            val invalid=errors(npm)
            check(invalid.any { "TS2345" in it && "total" in it }) { invalid }
        } finally { amount("pass(2)") }
        readAction {
            val file=File(root,".kjs-idea/kotlin/bindings").listFiles()!!.single { it.readText().contains("package npm.widgets\n") }
            val psi=PsiManager.getInstance(project).findFile(checkNotNull(LocalFileSystem.getInstance().findFileByIoFile(file))) as KtFile
            val label=psi.declarations.filterIsInstance<org.jetbrains.kotlin.psi.KtNamedDeclaration>().single { it.name=="label" }
            check(sync.references.generated(label)?.singleOrNull()?.containingFile?.name=="index.d.ts")
        }
        val gridFile = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/GridUse.kt")))
        val grid = readAction { PsiManager.getInstance(project).findFile(gridFile) as KtFile }
        val gridIssues = errors(grid)
        check(gridIssues.isEmpty()) { gridIssues }
        verifyEditor(project,grid,"cell.item.isbn",listOf(
            "cell.<caret>" to listOf("item","previous","select"),
            "cell.item.<caret>" to listOf("id","isbn"),
            "cell.previous?.<caret> ?: \"none\"" to listOf("id","isbn")
        ),"price",subset=true,nativeCompletion=true,absent=setOf("price","title"))
        check(errors(grid).isEmpty())
    }

    private suspend fun verifyStructuralInputs(project:Project,root:File) {
        val vf=checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/Cells.kt")))
        val file=readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
        val issues=errors(file)
        check(issues.isEmpty()){issues}
        verifyEditor(project,file,"factory.label",listOf("factory.<caret>" to listOf("label","render","setup")),
            "missingSibling",subset=true,nativeCompletion=true)
        verifyEditor(project,file,"view.child.count",listOf("view.child.<caret>" to listOf("count")),
            "invalidField",subset=true,nativeCompletion=true)
        val manager=PsiDocumentManager.getInstance(project)
        val doc=readAction { checkNotNull(manager.getDocument(file)) }
        val source=doc.text
        suspend fun edit(text:String)=withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project){doc.setText(text)}
            manager.commitDocument(doc)
        }
        try {
            edit(source.replace("cell.value=listOf(3,4)","cell.value=listOf(\"bad\")")
                .replace("view.child=replacement","view.child=replacement.unsafeCast<Wrong>()")
                .replace("val snapshot=frozen(original)","val snapshot=frozen(original); snapshot.child=replacement")
                .replace("val first:ForeignNode=factory.render()", "val first:DifferentNode=factory.render()"))
            val invalid=errors(file)
            check(invalid.any { "DifferentNode" in it }) { invalid }
            check(invalid.any { "TS2322" in it || "Wrong" in it } && invalid.any { "REASSIGNMENT" in it } &&
                invalid.any { "String" in it && "Int" in it }) { invalid }
        } finally { edit(source) }
        check(errors(file).isEmpty())
        println("[bindings] PASS external records, readonly writes and typed cells")
    }

    private suspend fun verifyStore(project:Project,root:File,sync:ProjectSync) {
        val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/Main.kt")))
        val file = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
        val initial = errors(file)
        println("[store] initial $initial")
        check(initial.isEmpty()) { initial }
        val consumer = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(File(root,"src/ArchiveUse.kt")))
        val archive = readAction { PsiManager.getInstance(project).findFile(consumer) as KtFile }
        val imported = errors(archive)
        check(imported.isEmpty()) { imported }
        verifyEditor(project,archive,"return row.label + code",listOf(
            "return row.<caret>" to listOf("id","label")
        ),"missing",mapOf("id" to "Double","label" to "String"))
        verifyEditor(project,archive,"return row.label + code",listOf(
            "return index.<caret>" to listOf("get"),
            "return indexFactory().<caret>" to listOf("invoke")
        ))
        verifyEditor(project,archive,"return row.label + code",listOf(
            "return state.<caret>" to listOf("child","id","name","greet"),
            "return ArchiveService().state.child.<caret>" to listOf("child","id","name","greet")
        ),"missing",mapOf("id" to "Double","name" to "String"),subset=true)
        val documents=PsiDocumentManager.getInstance(project)
        val client=readAction { checkNotNull(documents.getDocument(archive)) }
        val valid=client.text
        suspend fun updateArchive(text:String)=withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) { client.setText(text) }
            documents.commitDocument(client)
        }
        try {
            updateArchive(valid.replace("return row.label + code","""
                state.child.greet(1)
                state.child.missing
                state.id = 2.0
                return row.label + code
            """.trimIndent()))
            val invalid=errors(archive)
            check(invalid.any { "TS2345" in it } && invalid.any { "UNRESOLVED_REFERENCE on missing" in it } &&
                invalid.any { "VAL_REASSIGNMENT on state.id" in it }) { invalid }
        } finally { updateArchive(valid) }
        check(errors(archive).isEmpty())
        println("[store] KLIB-only generics, constructors, properties and members passed")
        verifyEditor(project,file,"local.store.BookSummary",listOf(
            "local.store.<caret>" to listOf("Book","BookSummary","Author","Page","default","Store")
        ),expectedTypes=mapOf("Book" to "type","Store" to "type + value"),subset=true)
        verifyEditor(project,file,"fun preview(book: BookSummary): String = book.title",listOf(
            "fun preview(book: BookSummary): String = book.<caret>" to listOf("id","title")
        ),"author",mapOf("id" to "Double","title" to "String"))
        verifyEditor(project,file,"page.current.title",listOf(
            "page.current.<caret>" to listOf("author","id","title")
        ))
        verifyEditor(project,file,"page.items[0].name",listOf(
            "page.items[0].<caret>" to listOf("name")
        ))
        verifyEditor(project,file,"val title: String = first.title",listOf(
            "val result = Store.<caret>" to listOf("create","invoke"),
            "val result = store.<caret>" to listOf("find","rename"),
            "val result = store.find(2.0).<caret>" to listOf("author","id","title")
        ))
        verifyEditor(project,file,"val byKey: String = typed.get(\"title\")",listOf(
            "val byKey = typed.<caret>" to listOf("get"),
            "val byKey = Store.create(js).<caret>" to listOf("get")
        ))
        val manager = PsiDocumentManager.getInstance(project)
        val doc = readAction { checkNotNull(manager.getDocument(file)) }
        val original = doc.text
        suspend fun edit(text:String) = withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
            manager.commitDocument(doc)
        }
        suspend fun awaitBindings(previous:Inference?) {
            withTimeout(90_000) {
                while (sync.client === previous || sync.client == null) {
                    check(sync.failure == null) { sync.failure.orEmpty() }
                    delay(250)
                }
            }
            withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
        }
        try {
            for ((expr,expected) in listOf(
                "typed.get(\"email\")" to "email",
                "val noReverse: Book = js" to "TYPE_MISMATCH",
                "books[0].author" to "TS2339",
                "val noNull: JsBook = null" to "NULL_FOR_NONNULL_TYPE",
                "val erased = any is Store<JsBook>" to "ERASED",
                "first.id = 4.0" to "VAL_REASSIGNMENT",
                "store.find(\"wrong\")" to "TS2345",
                "BookStore(32)" to "TS2345",
                "val bad: Store<String>? = null" to "TS2344",
                "fun mismatch(authors: Page<Author>): Page<JsBook> = authors" to "Page<Author>",
                "val bad: String = typed.get(\"id\")" to "TYPE_MISMATCH",
                "val bad = any is JsBook" to "CANNOT_CHECK_FOR_EXTERNAL_INTERFACE"
            )) {
                edit(original.replace("return books","$expr\n    return books"))
                val issues = errors(file)
                println("[store] $expr → $issues")
                check(issues.any { expected in it }) { issues }
            }
            val contracts=original+"""

                data class Wider(val id:Int,var title:String,val extra:Boolean)
                data class Missing(val id:Int)
                data class NonPublic(val id:Int, private var title:String)
                data class Hidden(val id:Int, @dev.kjs.JsIgnore var title:String)
                data class Renamed(val id:Int, @JsName("title") var label:String)
                data class Frozen(val id:Int,val title:String)
                data class Unrelated(val id:Boolean,var title:String)
                data class OptionalTitle(val id:Int,var title:String?)
                class PrivateSetter(val id:Int, text:String) {
                    var title:String=text
                        private set
                }
                fun compatible(book:Wider): JsBook = book
                fun renamed(book:Renamed): JsBook = book
                fun accept(book:Wider): String = preview(book)
                fun recursive(p: Page<JsBook>): String? = p.next?.current?.title
                fun other(p: Page<Author>): String? = p.next?.items?.get(0)?.name
                fun smartCast(v:Any):String? = if (v !is BookStore) null else v.find(1.0).title
                fun intIsStillInt(v:Wider):Int = v.id
                fun nullAllowed(): JsBook? = null
            """.trimIndent()
            edit(contracts)
            check(errors(file).isEmpty()) { errors(file) }
            for (type in listOf("Missing","Frozen","NonPublic","Hidden","Unrelated","OptionalTitle","PrivateSetter")) {
                edit(contracts+"\nfun rejected(v:$type): JsBook = v\n")
                val problems=errors(file)
                println("[store] reject $type → $problems")
                check(problems.any { "RETURN_TYPE_MISMATCH" in it }) { problems }
            }
            edit(original)
            val before = checkNotNull(sync.client)
            val added = original.replace("import local.store.Store", """
                import local.store.Store
                import local.extra.More
                import local.extra.Book as Alternate
                import local.reexport.Catalog
                import local.reexport.ReadCatalog
                import local.reexport.Reading as Entry
                import npm.vue.Ref
                import npm.vue.ref
            """.trimIndent()) +
                "\nfun added(x: More, y: Entry, z: Catalog): String = x.isbn + y.title + z.find(1.0).title\n" +
                "fun reactive(x: JsBook): String { val cell: Ref<JsBook> = ref(x); cell.value = x; return cell.value.title }\n" +
                "fun localCell(x: Book): Ref<Book> = ref(x)\n" +
                "fun catalog(value: Catalog): ReadCatalog = value\n" +
                "fun editions(value: Alternate): String = value.edition\n"
            edit(added)
            awaitBindings(before)
            val next = errors(file)
            check(next.isEmpty()) { next }
            edit(added+"\nfun typeOnly(v:Any) = v is ReadCatalog\n")
            check(errors(file).any { "CANNOT_CHECK_FOR_EXTERNAL_INTERFACE" in it }) { errors(file) }
            edit(added)
            verifyEditor(project,file,"x.isbn",listOf("x.<caret>" to listOf("isbn")))
            verifyEditor(project,file,"cell.value.title",listOf(
                "cell.value.<caret>" to listOf("author","id","title")
            ))
            verifyEditor(project,file,"value.edition",listOf("value.<caret>" to listOf("edition")))
            check(File(root,"src/Main.kt").readText()==original)
            withContext(Dispatchers.EDT) {
                val editor = EditorFactory.getInstance().createEditor(doc,project)
                try {
                    for ((use,source) in listOf(
                        "y: Entry" to "store.ts",
                        "z: Catalog" to "store.ts",
                        "value: Alternate" to "extra.ts",
                        "book: JsBook" to "store.ts"
                    )) {
                        val pos = doc.text.indexOf(use)
                        check(pos>=0) { use }
                        val at = pos + use.indexOf(": ") + 3
                        val targets = GotoDeclarationAction.findAllTargetElements(project,editor,at).orEmpty()
                        println("[store] go to $use → " + targets.map { it.containingFile.name })
                        check(targets.any { it.containingFile.name==source }) { "$use → $source" }
                    }
                } finally { EditorFactory.getInstance().releaseEditor(editor) }
            }
            readAction {
                val folder=File(root,".kjs-idea/kotlin/bindings")
                val bridge=folder.listFiles()!!.single { it.readText().contains("package local.reexport") }
                val generated=PsiManager.getInstance(project).findFile(checkNotNull(LocalFileSystem.getInstance().findFileByIoFile(bridge))) as KtFile
                for (name in listOf("Catalog","Reading")) {
                    val target=generated.declarations.filterIsInstance<org.jetbrains.kotlin.psi.KtNamedDeclaration>().first { it.name==name }
                    val source=checkNotNull(sync.references.generated(target)) { name }.single()
                    check(source.containingFile.name=="store.ts") { source }
                }
            }
            val current=sync.client
            edit(original)
            awaitBindings(current)
        } finally { if (doc.text!=original) edit(original) }
        check(errors(file).isEmpty())
    }

    private suspend fun verifyEditorPlugin(project:Project,root:File,sync:ProjectSync,files:Map<String,KtFile>) {
        val projections=sync.projections
        val manager=PsiDocumentManager.getInstance(project)
        val card=files.getValue("BookCard.kt")
        val shelf=files.getValue("Shelf.kt")
        val source=readAction { checkNotNull(manager.getDocument(card)) }
        val caller=readAction { checkNotNull(manager.getDocument(shelf)) }
        val original=source.text
        val usage=caller.text
        val generated=root.resolve(".kjs-idea/kotlin/components/shelf/BookCardKVueGenerated.kt")
        val stamp=generated.lastModified()
        val baseline=generated.readText()
        val first=sync.imported
        suspend fun await(after:Long) {
            withTimeout(45000) {
                while(projections.published<=after) {
                    check(projections.failure==null) { projections.failure.orEmpty() }
                    check(sync.failure==null) { sync.failure.orEmpty() }
                    delay(40)
                }
            }
            withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
            check(sync.imported===first)
            check(generated.lastModified()==stamp && generated.readText()==baseline)
            check(root.resolve("src/BookCard.kt").readText()==original && root.resolve("src/Shelf.kt").readText()==usage)
            val state=projections.snapshots.getValue("shelf")
            println("[editor] revision=${projections.published} files=${state.files.size} links=${state.links.size} diagnostics=${state.issues.map { it.code }}")
        }
        suspend fun edit(doc:com.intellij.openapi.editor.Document,text:String) {
            val before=projections.published
            val start=System.nanoTime()
            withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
                manager.commitDocument(doc)
            }
            await(before)
            println("[editor] edit to virtual declarations ${(System.nanoTime()-start)/1_000_000} ms")
        }
        suspend fun navigate(name:String,property:String) = withContext(Dispatchers.EDT) {
            val editor=EditorFactory.getInstance().createEditor(caller,project)
            try {
                val offset=caller.text.indexOf(name+" = ").also { check(it>=0) }+1
                val targets=GotoDeclarationAction.findAllTargetElements(project,editor,offset).orEmpty()
                println("[editor] $name → "+targets.map { it.containingFile.name+"@"+it.textOffset+":"+it.text.take(68) })
                check(targets.any { it.containingFile==card && it.textOffset==source.text.indexOf("val $property:")+4 })
            } finally { EditorFactory.getInstance().releaseEditor(editor) }
        }
        await(0)
        check(projections.snapshots.getValue("shelf").files.size==6)
        val openEditor=withContext(Dispatchers.EDT) {
            checkNotNull(FileEditorManager.getInstance(project).openTextEditor(
                com.intellij.openapi.fileEditor.OpenFileDescriptor(project,shelf.virtualFile),true))
        }
        suspend fun markup(code:String?,target:String="") {
            withTimeout(15000) {
                while (true) {
                    val errors=readAction {
                        com.intellij.codeInsight.daemon.impl.DaemonCodeAnalyzerImpl.getHighlights(
                            openEditor.document,com.intellij.lang.annotation.HighlightSeverity.ERROR,project)
                            .map { it.description.orEmpty() to it.startOffset }
                    }
                    if (if (code==null) errors.isEmpty() else errors.any { (text,at)->
                        code in text && caller.text.startsWith(target,at)
                    }) {
                        println("[editor] automatic markup: "+(code ?: "cleared"))
                        break
                    }
                    delay(60)
                }
            }
        }
        for ((name,file) in files) check(errors(file).isEmpty()) { "$name: ${errors(file)}" }
        check(projections.issues().isEmpty()) { projections.issues() }
        navigate("onSaved","saved")
        val extra="@Prop(required = true) private val isbn: String by property()"
        val added=original.replace("    @Emit private val edit", "    $extra\n    @Emit private val edit")
        edit(source,added)
        val missing=errors(shelf)
        println("[editor] missing: "+missing.map { it.take(110) })
        check(missing.any { "isbn" in it })
        check(projections.issues().any { it.code=="REQUIRED_PROP" && "isbn" in it.message })
        markup("REQUIRED_PROP","BookCard")
        verifyEditor(project,shelf,"BookCard(key = key,",listOf("BookCard(<caret>, key = key," to listOf("isbn =")),
            subset=true,nativeCompletion=true)
        val completed=usage.replace("BookCard(key = key,","BookCard(isbn = \"978\", key = key,")
        edit(caller,completed)
        check(errors(shelf).isEmpty()) { errors(shelf) }
        navigate("isbn","isbn")
        edit(source,added.replace("val isbn: String","val isbn: Int"))
        check(errors(shelf).any { "MISMATCH" in it || "Argument type mismatch" in it }) { errors(shelf) }
        edit(source,original)
        check(errors(shelf).any { "isbn" in it || "NAMED_PARAMETER" in it }) { errors(shelf) }
        edit(caller,usage)
        check(errors(shelf).isEmpty())
        edit(source,original.replace("val saved: (Int)","val saved: (String)"))
        check(errors(shelf).any { "MISMATCH" in it || "Argument type mismatch" in it }) { errors(shelf) }
        edit(source,original.replace("@Emit private val saved", "@Emit(name = \"page-saved\") private val saved"))
        edit(caller,usage.replace("onSaved =","onPageSaved ="))
        check(errors(shelf).isEmpty()) { errors(shelf) }
        navigate("onPageSaved","saved")
        edit(caller,usage)
        edit(source,original.replace("@Prop(required = true) private val bookKey", "@Prop private val bookKey"))
        check(projections.issues().any { it.code=="OPTIONAL_PROP_DEFAULT" }) { projections.issues() }
        edit(source,original)
        edit(caller,usage.replace("private var keyword","private val keyword"))
        check(projections.issues().any { it.code=="BINDING_READ_ONLY" }) { projections.issues() }
        markup("BINDING_READ_ONLY","keyword")
        edit(caller,usage.replace("vModel = keyword","vModel = \"fixed\""))
        check(projections.issues().any { it.code=="BINDING_TARGET" }) { projections.issues() }
        markup("BINDING_TARGET","\"fixed\"")
        edit(caller,usage.replace("ShelfHeader()","ShelfHeader { if (true) slot(\"header\") { } }"))
        check(projections.issues().any { it.code=="SLOT_PLACEMENT" }) { projections.issues() }
        markup("SLOT_PLACEMENT","slot")
        edit(caller,usage.replace("ShelfHeader()","ShelfHeader { slot(\"header\") { } }"))
        check(projections.issues().none { it.code=="SLOT_PLACEMENT" })
        edit(caller,usage)
        check(projections.issues().isEmpty() && errors(shelf).isEmpty() && errors(card).isEmpty())
        markup(null)
        println("[editor] unsaved component contract, diagnostics and navigation passed without saving, KSP regeneration or project sync")
    }

    private suspend fun verifyUnrelatedProject(parent:File) {
        val dir=parent.resolve("ordinary-app").apply { mkdirs() }
        dir.resolve("package.json").writeText("""{"name":"other","private":true}""")
        // Give the control project a JVM source root. A loose .kt file in a
        // plain directory has no module and need not receive K2 diagnostics.
        dir.resolve(".idea").mkdirs()
        dir.resolve(".idea/modules.xml").writeText("""
            <project version="4"><component name="ProjectModuleManager"><modules>
              <module fileurl="file://${'$'}PROJECT_DIR${'$'}/plain.iml" filepath="${'$'}PROJECT_DIR${'$'}/plain.iml"/>
            </modules></component></project>
        """.trimIndent())
        dir.resolve("plain.iml").writeText("""
            <module type="JAVA_MODULE" version="4"><component name="NewModuleRootManager">
              <content url="file://${'$'}MODULE_DIR${'$'}"><sourceFolder url="file://${'$'}MODULE_DIR${'$'}/src" isTestSource="false"/></content>
              <orderEntry type="sourceFolder" forTests="false"/>
            </component></module>
        """.trimIndent())
        val source=dir.resolve("src/Plain.kt").apply {
            parentFile.mkdirs()
            writeText("class Plain { fun copy(): Plain = missingSymbol }")
        }
        val project=checkNotNull(ProjectUtil.openOrImportAsync(dir.toPath(),OpenProjectTask {}))
        try {
            withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
            val vf=checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(source))
            val file=readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
            val problems=errors(file)
            check(problems.any { "UNRESOLVED_REFERENCE" in it && "missingSymbol" in it }) { problems }
            check(problems.none { "kjs" in it || "TS23" in it }) { problems }
            check(project.getServiceIfCreated(ProjectSync::class.java)==null)
            check(!EnvironmentWidgetFactory().isAvailable(project) && !dir.resolve(".kjs-idea").exists())
            println("[installed] unrelated project keeps Kotlin diagnostics and has no kjs importer or widget")
        } finally {
            withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
        }
    }

    private suspend fun errors(file: KtFile) = readAction {
        analyze(file) {
            file.collectDiagnostics(KaDiagnosticCheckerFilter.EXTENDED_AND_COMMON_CHECKERS)
                .filter { it.severity == KaSeverity.ERROR }
                .map { "${it.factoryName} on ${it.psi.text.take(65)}: ${it.defaultMessage}" }
        }
    }

    private suspend fun verifyCarrier(project: Project, file: KtFile) {
        readAction {
            analyze(file) {
                val props = com.intellij.psi.util.PsiTreeUtil.findChildrenOfType(file, org.jetbrains.kotlin.psi.KtProperty::class.java)
                val types = props.associate { p ->
                    val t = p.initializer?.expressionType as? org.jetbrains.kotlin.analysis.api.types.KaClassType
                    p.name to (t?.classId?.asSingleFqName()?.asString() + if (t?.isMarkedNullable == true) "?" else "")
                }
                println("[carrier] expression types $types")
                for (name in listOf("user", "badge", "wrapped", "selected"))
                    check(types[name]?.startsWith("dev.kjs.editor.")==true &&
                        props.single { it.name==name }.initializer?.expressionType?.hasEditorView()==true) { types }
                for (name in listOf("direct", "rank", "other")) check(types[name] == "kotlin.Int") { types }
                for (name in listOf("name", "title")) check(types[name] == "kotlin.String") { types }
                check(types["note"] == "kotlin.String?") { types }
            }
        }
        val target = "val title: String = describe(user)"
        verifyEditor(project, file, target, listOf(
            "val title = listOf(user)[0].meta.<caret>" to listOf("rank"),
            "val title = (if (direct > 0) user else null)?.<caret>" to listOf("meta", "name"),
            """val title = record("first" to user).<caret>""" to listOf("first"),
            """val title = record("second" to user).<caret>""" to listOf("second"),
            "val title = (if (direct > 0) user else badge).<caret>" to listOf("meta")
        ), "email", mapOf("rank" to "Int", "meta" to "{ rank }", "name" to "String",
            "first" to "{ meta, name }", "second" to "{ meta, name }"))
        val manager = PsiDocumentManager.getInstance(project)
        val doc = readAction { checkNotNull(manager.getDocument(file)) }
        val original = doc.text
        suspend fun edit(line: String) = withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) {
                doc.setText(original.replace(target,line + "\n    " + target))
            }
            manager.commitDocument(doc)
        }
        try {
            val variable = """var item = record("name" to "Ada")"""
            val maybe = "val maybe = if (direct > 0) user else null"
            for ((line,expect) in listOf(
                "$variable\n    item = user" to null,
                "$variable\n    item = badge" to "ASSIGNMENT_TYPE_MISMATCH",
                "val sharedRank: Int = (if (direct > 0) user else badge).meta.rank" to null,
                "$maybe\n    val maybeName: String? = maybe?.name" to null,
                "$maybe\n    val unsafe: String = maybe.name" to "UNSAFE_CALL",
                "$maybe\n    if (maybe != null) { val n: Int = maybe.meta.rank }" to null
            )) {
                edit(line)
                val issues = errors(file)
                println("[carrier] ${line.substringAfterLast('\n').trim()} -> $issues")
                if (expect == null) check(issues.isEmpty()) { issues }
                else check(issues.any { expect in it }) { issues }
            }
        } finally {
            withContext(Dispatchers.EDT) {
                WriteCommandAction.runWriteCommandAction(project) { doc.setText(original) }
                manager.commitDocument(doc)
            }
        }
        check(errors(file).isEmpty())
    }

    private suspend fun verifyKlib(project: Project, file: KtFile) {
        val initial = errors(file)
        check(initial.isEmpty()) { initial }
        val target = "val title: String = describe(user)"
        verifyEditor(project, file, target, listOf(
            "val title = preset().<caret>" to listOf("meta", "name"),
            "val title = user.meta.<caret>" to listOf("rank"),
            "val title = wrapped.<caret>" to listOf("badge", "profile"),
            "val title = wrapped.profile.<caret>" to listOf("meta", "name"),
            "val title = wrapped.profile.meta.<caret>" to listOf("rank"),
            """val title = record("profile" to preset()).profile.meta.<caret>""" to listOf("rank"),
            "val title = selected.<caret>" to listOf("rank"),
            """val title = field(user, "meta").<caret>""" to listOf("rank"),
            "val title = badge.<caret>" to listOf("code", "meta", "note"),
            "val title = wrapped.badge.meta.<caret>" to listOf("rank"),
        ), "email", mapOf("rank" to "Int", "name" to "String", "code" to "String", "note" to "String?",
            "profile" to "{ meta, name }", "meta" to "{ rank }"))
        verifyEditor(project, file, target, listOf(
            """val title = example.lookup.badge("gold").meta.<caret>""" to listOf("rank"),
        ), expectedTypes = mapOf("rank" to "String"))
        verifyEditor(project, file, target, listOf(
            """val title = describe(record("<caret>" to ""))""" to listOf("meta", "name"),
            """val title = describe(record("meta" to record("<caret>" to 1)))""" to listOf("rank"),
        ))
        val manager = PsiDocumentManager.getInstance(project)
        val doc = readAction { checkNotNull(manager.getDocument(file)) }
        val original = doc.text
        suspend fun edit(line: String) = withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) {
                doc.setText(original.replace("wrapped.profile.meta.rank = rank + 1",line))
            }
            manager.commitDocument(doc)
        }
        try {
            for ((bad, expected) in listOf(
                """wrapped.profile.meta.rank = "4"""" to "TYPE_MISMATCH",
                """selected.rank = "4"""" to "TYPE_MISMATCH",
                """badge.code = "changed"""" to "VAL_REASSIGNMENT",
                "badge.note.length" to "UNSAFE_CALL",
                """field(user, "email")""" to "TS2345",
                """val wrong: String = field(selected, "rank")""" to "TYPE_MISMATCH",
            )) {
                edit(bad)
                val issues = errors(file)
                println("[klib] $bad -> $issues")
                check(issues.any { expected in it }) { issues }
            }
        } finally {
            edit("wrapped.profile.meta.rank = rank + 1")
        }
        check(errors(file).isEmpty())
    }

    private suspend fun verifyGenerics(project: Project, file: KtFile) {
        val initial = errors(file)
        check(initial.isEmpty()) { initial }
        verifyEditor(project,file,"val deep: Int = state.count",listOf(
            "val deep = state.<caret>" to listOf("count","user"),
            "val deep = kept.count.<caret>" to listOf("value")
        ),expectedTypes=mapOf("count" to "Int","value" to "Int"))
        verifyEditor(project,file,"val user: String = summary.value.name",listOf(
            "val user = bag.<caret>" to listOf("summary"),
            "val user = summary.value.<caret>" to listOf("name")
        ),expectedTypes=mapOf("name" to "String"))
        verifyEditor(project,file,"val before: String = previous.name",listOf(
            "val before = previous.<caret>" to listOf("name"),
            "val before = next.<caret>" to listOf("name")
        ),"email",mapOf("name" to "String"))
        verifyEditor(project,file,"val change: String = old.name + current.name",listOf(
            "val change = old.<caret>" to listOf("name"),
            "val change = current.<caret>" to listOf("name")
        ),"email",mapOf("name" to "String"))
        verifyEditor(project,file,"val initial: Int = runner()",listOf(
            "val initial = runner.<caret>" to listOf("effect","invoke")
        ),expectedTypes=mapOf("invoke" to "() -> Int"))
        verifyEditor(project,file,"""val message: String = words["title"]""",listOf(
            "val message = words.<caret>" to listOf("get","set")
        ),expectedTypes=mapOf("get" to "(String) -> String","set" to "(String, String) -> Unit"))
        verifyEditor(project,file,"val modelName: String = model.value",listOf(
            "val modelName = model.<caret>" to listOf("value")
        ),expectedTypes=mapOf("value" to "String"))
        val manager = PsiDocumentManager.getInstance(project)
        val doc = readAction { checkNotNull(manager.getDocument(file)) }
        val original = doc.text
        suspend fun edit(source: String) = withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) { doc.setText(source) }
            manager.commitDocument(doc)
        }
        try {
            edit(original.replace("count.value = shallow + deep","count.value = user\n    summary.value = state.user"))
            val failures = errors(file)
            println("[type-system] generic writes $failures")
            check(failures.any { "TYPE_MISMATCH" in it && "Int" in it })
            check(failures.any { "VAL_REASSIGNMENT" in it })
            edit(original.replace("send(\"save\", message)", "send(\"typo\", message)")
                .replace("val initial: Int", "val initial: Boolean")
                .replace("val message: String", "val message: Int"))
            val issues = errors(file)
            println("[type-system] operator checks $issues")
            check(issues.any { "TS2345" in it && "typo" in it && "save" in it })
            check(issues.count { "TYPE_MISMATCH" in it } >= 2)
        } finally { edit(original) }
        check(errors(file).isEmpty())
    }

    private suspend fun verifyPolicies(project: Project, sync: ProjectSync, root: File) {
        val fs = LocalFileSystem.getInstance()
        val config = checkNotNull(fs.refreshAndFindFileByIoFile(root.resolve("kotlin.json")))
        val original = root.resolve("kotlin.json").readText()
        val file = checkNotNull(fs.refreshAndFindFileByIoFile(root.resolve("src/Policy.kt")))
        for (mode in listOf("typescript", "error", "dynamic", "typescript").withIndex()) {
            val policy = mode.value
            if (mode.index != 0) {
                val before = sync.client
                val text = original.replace("\"fallback\": \"typescript\"", "\"fallback\": \"$policy\"")
                withContext(Dispatchers.EDT) {
                    WriteCommandAction.runWriteCommandAction(project) { VfsUtil.saveText(config, text) }
                }
                withTimeout(90_000) {
                    while (sync.client == null || sync.client === before) {
                        check(sync.failure == null) { sync.failure.orEmpty() }
                        delay(200)
                    }
                }
                withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
            }
            val problems = errors(readAction { PsiManager.getInstance(project).findFile(file) as KtFile })
            println("[type-system] fallback=$policy $problems")
            check(problems.any { "TS2769" in it })
            when (policy) {
                "typescript" -> check(problems.any { "TYPE_MISMATCH" in it && "String" in it })
                "error" -> check(problems.any { "typescript.fallback is error" in it })
                "dynamic" -> check(problems.none { "TYPE_MISMATCH" in it || "needs TypeScript" in it })
            }
        }
    }

    private suspend fun verifyNativeView(project: Project, file: KtFile) {
        val manager = PsiDocumentManager.getInstance(project)
        val document = readAction { checkNotNull(manager.getDocument(file)) }
        val source = document.text
        suspend fun edit(text: String) = withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) { document.setText(text) }
            manager.commitDocument(document)
        }
        check(errors(file).isEmpty()) { errors(file) }
        verifyEditor(project,file,"first.value.name",listOf("first.value.<caret>" to listOf("name","ordinal")),
            "missing",subset=true,nativeCompletion=true)
        try {
            edit(source.replace("section = Section.List","section = 1"))
            val write = errors(file)
            check(write.any { "TYPE_MISMATCH" in it }) { write }
            edit(source + "\nfun twice(): Int = nested().value.value\nfun wrong(): Handle<Int> = nested().value\nfun badProxy(): Int = deep(State(create())).count.value\n")
            val diagnostics = errors(file)
            check(diagnostics.count { "UNRESOLVED_REFERENCE on value" in it } == 2) { diagnostics }
            check(diagnostics.any { "TYPE_MISMATCH" in it }) { diagnostics }
            println("[native] unsaved diagnostics $diagnostics")
            val fields = source + "\n" + """

                fun checkCarrier(): Handle<Int> {
                    val row = shallow(dev.kjs.jsObject("count" to wrapCell(5)))
                    val field: Handle<Int> = bridge.select(row, "count")
                    val number: Int = bridge.columns(row).count.value
                    val original: State = unwrap(deep(State(field)))
                    return original.count
                }
            """.trimIndent()
            edit(fields)
            check(errors(file).isEmpty()) { errors(file) }
            edit(fields.replace("columns(row).count.value", "columns(row).count.value.value")
                .replace("original: State", "original: Int").replace("return original.count", "return field"))
            val invalid = errors(file)
            check(invalid.any { "UNRESOLVED_REFERENCE on value" in it } && invalid.any { "TYPE_MISMATCH" in it }) { invalid }
            println("[native] restored source and named property references $invalid")
        } finally { edit(source) }
        check(errors(file).isEmpty())
    }

    private suspend fun verifyWrites(project: Project, file: KtFile) {
        verifyEditor(project,file,"headers.Accept",listOf("headers.<caret>" to listOf("Accept")),
            "Acceppt",subset=true,absent=setOf("Content-Type","name"))
        val manager = PsiDocumentManager.getInstance(project)
        val doc = readAction { checkNotNull(manager.getDocument(file)) }
        val original = doc.text
        suspend fun edit(line: String) = withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) {
                doc.setText(original.replace("user.address.city = city.uppercase()", line))
            }
            manager.commitDocument(doc)
        }
        try {
            for (line in listOf("user.address.city = 42", "user.address.postal.verified = \"yes\"", "user.count = false",
                """dev.kjs.jsDictionary("Accept" to "yes")["later"] = 42""")) {
                edit(line)
                val issues = errors(file)
                println("[jso] $line -> $issues")
                check(issues.any { "TYPE_MISMATCH" in it }) { issues }
            }
            edit("user.address.postal.email = \"invalid\"")
            val missing = errors(file)
            println("[jso] missing field -> $missing")
            check(missing.any { "UNRESOLVED_REFERENCE on email" in it })
        } finally {
            edit("user.address.city = city.uppercase()")
        }
        check(errors(file).isEmpty())
    }

    private suspend fun verifyEditor(project: Project, file: KtFile, target: String,
                                     cases: List<Pair<String, List<String>>>, rejected: String? = null,
                                     expectedTypes: Map<String, String> = emptyMap(), subset: Boolean = false,
                                     nativeCompletion: Boolean = false, absent: Set<String> = emptySet()) {
        val manager = PsiDocumentManager.getInstance(project)
        val doc = readAction { checkNotNull(manager.getDocument(file)) }
        val editor = withContext(Dispatchers.EDT) { EditorFactory.getInstance().createEditor(doc, project) }
        val original = doc.text
        check(target in original)
        suspend fun edit(source: String) = withContext(Dispatchers.EDT) {
            WriteCommandAction.runWriteCommandAction(project) { doc.setText(source) }
            manager.commitDocument(doc)
        }
        try {
            for ((code, expected) in cases) {
                val text = original.replace(target, code)
                val offset = text.indexOf("<caret>")
                edit(text.replace("<caret>", "IntellijIdeaRulezzz"))
                val items = readAction {
                    // Native K2 contributors analyse the dummy identifier
                    // in a dangling PSI copy while retaining the real editor.
                    val parameters = if (nativeCompletion) editorParameters(file,editor,offset,file.copy() as KtFile)
                        else editorParameters(file,editor,offset)
                    val lookups = sortedMapOf<String, String?>()
                    CompletionService.getCompletionService().getVariantsFromContributors(parameters, null) {
                        val item = it.lookupElement
                        val display = LookupElementPresentation()
                        item.renderElement(display)
                        lookups[item.lookupString] = display.typeText
                    }
                    lookups
                }
                println("[kjs] completion " + if (items.size > 20) "${items.size} candidates" else items)
                check(if (subset) items.keys.containsAll(expected) else items.keys.toList() == expected) { "Expected $expected, got $items" }
                check(items.keys.none { it in absent }) { "Unexpected candidates: "+items.keys.intersect(absent) }
                for (key in expected) if (key in expectedTypes) check(items[key] == expectedTypes[key]) { items }
                if (rejected != null) {
                    edit(text.replace("<caret>", rejected))
                    val issues = errors(file)
                    println("[shelf] $rejected: $issues")
                    if (rejected in expected) check(issues.isEmpty())
                    else check(issues.any { "UNRESOLVED_REFERENCE on $rejected" in it ||
                        "UNRESOLVED_REFERENCE_WRONG_RECEIVER on $rejected" in it })
                }
            }
        } finally {
            edit(original)
            withContext(Dispatchers.EDT) { EditorFactory.getInstance().releaseEditor(editor) }
        }
    }
}
