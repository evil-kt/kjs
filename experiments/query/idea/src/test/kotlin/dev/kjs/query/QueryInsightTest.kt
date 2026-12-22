package dev.kjs.query

import com.intellij.codeInsight.lookup.LookupManager
import com.intellij.facet.FacetManager
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.psi.PsiDocumentManager
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.roots.DependencyScope
import com.intellij.openapi.roots.ModuleRootModificationUtil
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.testFramework.fixtures.LightJavaCodeInsightFixtureTestCase
import com.intellij.openapi.components.PathMacroManager
import com.intellij.openapi.util.JDOMUtil
import org.jetbrains.kotlin.config.deserializeFacetSettings
import org.jetbrains.kotlin.idea.base.platforms.KotlinJavaScriptLibraryKind
import org.jetbrains.kotlin.idea.facet.KotlinFacetType
import org.jetbrains.kotlin.platform.js.JsPlatforms
import java.io.File

class QueryInsightTest : LightJavaCodeInsightFixtureTestCase() {
    private fun setupJs(demo: File) {
        val model = JDOMUtil.load(File(demo.parentFile, "Query.iml"))
        val components = model.getChildren("component").associateBy { it.getAttributeValue("name") }
        val config = components.getValue("FacetManager").getChild("facet")!!.getChild("configuration")!!
        val library = components.getValue("NewModuleRootManager").getChildren("orderEntry")
            .single { it.getAttributeValue("type") == "module-library" }.getChild("library")!!
        val url = library.getChild("CLASSES")!!.getChild("root")!!.getAttributeValue("url")
        val lib = File(System.getProperty("kjs.stdlib"))
        check(lib.isFile)
        assertEquals(VfsUtil.getUrlForLibraryRoot(lib), PathMacroManager.getInstance(project).expandPath(url))
        assertEquals(KotlinJavaScriptLibraryKind.kindId, library.getAttributeValue("type"))
        ApplicationManager.getApplication().runWriteAction {
            val manager = FacetManager.getInstance(module)
            val facet = manager.createFacet(KotlinFacetType.INSTANCE, "Kotlin", null)
            val js = deserializeFacetSettings(config)
            assertEquals(JsPlatforms.defaultJsPlatform, js.targetPlatform)
            facet.configuration.settings.apply {
                useProjectSettings = js.useProjectSettings
                targetPlatform = js.targetPlatform
                compilerArguments = js.compilerArguments
                updateMergedArguments()
            }
            manager.createModifiableModel().apply { addFacet(facet); commit() }
        }
        ModuleRootModificationUtil.addModuleLibrary(
            module, "kotlin-stdlib-js", listOf(VfsUtil.getUrlForLibraryRoot(lib)),
            emptyList(), emptyList(), DependencyScope.COMPILE, false
        ) { it.kind = KotlinJavaScriptLibraryKind }
    }

    private fun edit(text: String) {
        val doc = myFixture.editor.document
        val caret = text.indexOf("<caret>")
        LookupManager.getInstance(project).hideActiveLookup()
        WriteCommandAction.runWriteCommandAction(project) { doc.setText(text.replace("<caret>", "")) }
        PsiDocumentManager.getInstance(project).commitDocument(doc)
        if (caret >= 0) myFixture.editor.caretModel.moveToOffset(caret)
    }

    private fun completions(code: String): List<String> {
        edit(code)
        myFixture.completeBasic()
        val result = myFixture.lookupElementStrings.orEmpty().sorted()
        println("Completion " + result)
        return result
    }

    private fun highlights(code: String): List<String> {
        edit(code)
        val errors = myFixture.doHighlighting(HighlightSeverity.ERROR)
        val tokens = errors.map { myFixture.editor.document.text.substring(it.startOffset, it.endOffset) }
        println("Highlight " + errors.map { it.description } + " on " + tokens)
        return tokens
    }

    fun testQuery() {
        val demo = File(System.getProperty("kjs.sources"))
        setupJs(demo)
        demo.listFiles()!!.filter { it.name == "QueryApi.kt" || it.name.startsWith("Npm_") }
            .forEach { myFixture.addFileToProject(it.name, it.readText()) }
        myFixture.configureByText("Use.kt", "")
        val query = """
            import dev.kjs.tables.query
            fun use() {
                val users = query("users", arrayOf("id", "name"))
                val user = users[0]
                user.<caret>
            }
        """.trimIndent()
        assertEquals(listOf("id", "name"), completions(query))
        assertEquals(listOf("email"), highlights(query.replace("<caret>", "email")))
        assertEquals(emptyList<String>(), highlights(query.replace("user.<caret>", """
            val id: Double = user.id
            val name: String = user.name
        """)))
        // Keep the same unsaved editor document, change only the selected keys.
        val other = query.replace("\"id\", \"name\"", "\"email\", \"active\"")
        assertEquals(listOf("active", "email"), completions(other))
        assertEquals(emptyList<String>(), highlights(other.replace("<caret>", "email")))
        assertEquals(listOf("name"), highlights(other.replace("<caret>", "name")))
        val orders = query.replace("users", "orders").replace("\"name\"", "\"total_cents\"")
        assertEquals(listOf("id", "total_cents"), completions(orders))
        assertEquals(listOf("\"typo\""), highlights(query.replace("\"id\"", "\"typo\"").replace("<caret>", "name")))
        val inspect = """
            import dev.kjs.tables.inspect
            fun check(input: String) {
                val data = inspect(input)
                data.<caret>
            }
        """.trimIndent()
        assertEquals(listOf("size", "text"), completions(inspect))
        assertEquals(listOf("amount"), highlights(inspect.replace("<caret>", "amount")))
        assertEquals(listOf("text"), highlights(inspect.replace("inspect(input)", "inspect(4.0)").replace("<caret>", "text")))
        val named = """
            import dev.kjs.tables.named
            fun live() {
                val result = named("editorOnly", 42.0)
                val n: Double = result.editorOnly
            }
        """.trimIndent()
        assertEquals(emptyList<String>(), highlights(named))
        assertEquals(listOf("editorOnly"), highlights(named.replace("\"editorOnly\"", "\"other\"")))
        assertEquals(listOf("true"), highlights("import dev.kjs.tables.convert\nfun nope() = convert(true)"))
        val signals = """
            import dev.kjs.tables.signals
            fun use() {
                val events = signals("save")
                events.<caret>
            }
        """.trimIndent()
        assertEquals(listOf("offSave", "onSave"), completions(signals))
        val changed = signals.replace("\"save\"", "\"archive\"")
        assertEquals(listOf("offArchive", "onArchive"), completions(changed))
        assertEquals(listOf("onSave"), highlights(changed.replace("<caret>", "onSave")))
        assertEquals(emptyList<String>(), highlights(changed.replace("<caret>", "onArchive")))
        val callback = """
            import dev.kjs.tables.select
            fun example() {
                val names = select("users", arrayOf("name", "id")) { row -> row.<caret> }
            }
        """.trimIndent()
        assertEquals(listOf("id", "name"), completions(callback))
        // K2 may additionally flag the generic result if the body has no type.
        val badCallback = highlights(callback.replace("<caret>", "email"))
        assertTrue(badCallback.contains("email"))
        assertTrue(badCallback.all { it == "email" || it == "select" })
        val edited = callback.replace("\"name\", \"id\"", "\"email\", \"active\"")
        assertEquals(listOf("active", "email"), completions(edited))
        val methods = "import dev.kjs.tables.formatter\nfun use() { formatter(\"!\").<caret> }"
        assertEquals(listOf("label", "prefix", "wrap"), completions(methods))
        assertEquals(listOf("false"), highlights(methods.replace("<caret>", "label(false)")))
        assertEquals(listOf("42.0"), highlights("import dev.kjs.npm.vue.capitalize\nfun use() = capitalize(42.0)"))
        assertEquals(emptyList<String>(), highlights(File(demo, "Query.kt").readText()))
        val ordinary = completions("interface Item { val code: String }\nfun use(item: Item) { item.<caret> }")
        assertTrue(ordinary.containsAll(listOf("code", "toString")))
        System.getProperty("kjs.kvue")?.let { checkKvue(File(it)) }
    }

    private fun checkKvue(root: File) {
        val model = JDOMUtil.load(File(root, "KVUE.iml"))
        val entries = model.getChildren("component").flatMap { it.getChildren("orderEntry") }
        for (library in entries.mapNotNull { it.getChild("library") }) {
            val name = library.getAttributeValue("name")
            if (name == "kotlin-stdlib-js") continue
            val lib = File(root, "build/libs/$name.klib")
            check(lib.isFile)
            ModuleRootModificationUtil.addModuleLibrary(
                module, name, listOf(VfsUtil.getUrlForLibraryRoot(lib)),
                emptyList(), emptyList(), DependencyScope.COMPILE, false
            ) { it.kind = KotlinJavaScriptLibraryKind }
        }
        val generated = File(root, "build/ide/DirectoryKVueGenerated.kt")
        myFixture.addFileToProject(generated.name, generated.readText())
        val src = File(root, "src/Directory.kt").readText()
        assertEquals(emptyList<String>(), highlights(src))
        assertEquals(listOf("id", "name"), completions(src.replace("user.name", "user.<caret>")))
        assertEquals(listOf("email"), highlights(src.replace("user.name", "user.email")))
        assertEquals(emptyList<String>(), highlights(src))
    }
}
