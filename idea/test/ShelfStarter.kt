@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
package dev.kjs.query

import com.intellij.codeInsight.completion.*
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
            check(root.name.startsWith("shelf-") && !File(root, ".idea").exists())
            println("[shelf] importing clean project $root")
            check(PluginManagerCore.isDisabled(PluginId.getId("com.intellij.gradle")))
            if (root.name != "shelf-overlay") check(!File(root, "tsconfig.json").exists() && !File(root, ".kjs").exists())
            val project = checkNotNull(ProjectUtil.openOrImportAsync(root.resolve("kotlin.json").toPath(), OpenProjectTask {}))
            check(project.basePath?.let(::File)?.canonicalFile == root)
            println("[shelf] opened, trusted=${TrustedProjects.isProjectTrusted(project)}")
            val sync = project.service<ProjectSync>()
            withTimeout(200_000) {
                while (sync.imported == null) {
                    check(sync.failure == null) { sync.failure.orEmpty() }
                    delay(250)
                }
            }
            println("[shelf] model received")
            withContext(Dispatchers.IO) { DumbService.getInstance(project).waitForSmartMode() }
            val model = checkNotNull(sync.imported)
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
                IdeaHooks.verify()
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
                check(sync.client === first) { "Unsaved edits restarted the TS service" }
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[jso] PASS")
                exitProcess(0)
            }
            if (root.name == "shelf-environments") {
                check(sync.environments.toSet() == setOf("shared", "cli", "web"))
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
                withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
                File(root, ".kjs/verified").writeText("OK")
                println("[environments] PASS")
                exitProcess(0)
            }
            val installed = root.resolve("node_modules/@icecreamqaq/kvue").canonicalFile
            check(model.manifests.single().canonicalFile == installed.resolve("package.json"))
            check(model.libraries.size == 5 && model.processors.size == 5 && model.compilerPlugins.size == 2)
            check(model.libraries.count { it.name == "dev.kjs.runtime.klib" } == 1)
            check((model.manifests + model.libraries.drop(1).filterNot { it.name == "dev.kjs.runtime.klib" } + model.processors + model.compilerPlugins)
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
            withTimeout(200_000) {
                while (sync.declarations == null) {
                    check(sync.failure == null) { sync.failure.orEmpty() }
                    delay(300)
                }
            }
            val dts = File(sync.declarations!!).readText()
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
                while (sync.skippedSyncs == skipped) {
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
            val pending = original.replace("import npm.vue.capitalize",
                "import npm.vue.capitalize\nimport npm.vue.ref as stateOf\nimport local.extra.additional") +
                "\nprivate fun preview(): Int = stateOf(42).value\nprivate fun jsValue(): Double = additional()\n"
            editCover(pending)
            waitForBindings(before)
            val fresh = sync.client
            val extraErrors = errors(cover)
            check(extraErrors.isEmpty()) { extraErrors }
            verifyEditor(project,cover,"stateOf(42).value",listOf("stateOf(42).<caret>" to listOf("value")))
            check(root.resolve("src/BookCover.kt").readText() == original)
            editCover(original)
            waitForBindings(fresh)
            check(errors(cover).isEmpty())
            println("[shelf] unsaved npm and local imports resolved, checked and reverted without writing Kotlin")
            withContext(Dispatchers.EDT) { ProjectManager.getInstance().closeAndDispose(project) }
            File(root, ".kjs/verified").writeText("OK")
            println("[shelf] PASS")
            exitProcess(0)
        } catch (t: Throwable) {
            t.printStackTrace()
            exitProcess(1)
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
                    check(types[name] == "dev.kjs.jsinfer") { types }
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

    private suspend fun verifyWrites(project: Project, file: KtFile) {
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
            for (line in listOf("user.address.city = 42", "user.address.postal.verified = \"yes\"", "user.count = false")) {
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
                                     expectedTypes: Map<String, String> = emptyMap(), subset: Boolean = false) {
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
                    val parameters = CompletionParameters(checkNotNull(file.findElementAt(offset)), file,
                        CompletionType.BASIC, offset, 1, editor, CompletionProcess { false })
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
                for (key in expected) if (key in expectedTypes) check(items[key] == expectedTypes[key]) { items }
                if (rejected != null) {
                    edit(text.replace("<caret>", rejected))
                    val issues = errors(file)
                    println("[shelf] $rejected: $issues")
                    if (rejected in expected) check(issues.isEmpty())
                    else check(issues.any { "UNRESOLVED_REFERENCE on $rejected" in it })
                }
            }
        } finally {
            edit(original)
            withContext(Dispatchers.EDT) { EditorFactory.getInstance().releaseEditor(editor) }
        }
    }
}
