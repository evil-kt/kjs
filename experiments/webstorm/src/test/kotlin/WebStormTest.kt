package dev.kjs.webstorm

import com.intellij.codeInsight.completion.CompletionType
import com.intellij.codeInsight.editorActions.CompletionAutoPopupHandler
import com.intellij.codeInsight.navigation.actions.GotoDeclarationAction
import com.intellij.ide.plugins.PluginManagerCore
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.lang.javascript.inspections.JSDeprecatedSymbolsInspection
import com.intellij.lang.javascript.inspections.JSUnresolvedReferenceInspection
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.IdeActions
import com.intellij.openapi.application.ApplicationInfo
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.components.service
import com.intellij.openapi.editor.impl.DocumentMarkupModel
import com.intellij.openapi.extensions.PluginId
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileTypes.SyntaxHighlighterFactory
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.openapi.vfs.newvfs.impl.VfsRootAccess
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiElement
import com.intellij.psi.impl.source.tree.injected.InjectedLanguageEditorUtil
import com.intellij.testFramework.PlatformTestUtil
import com.intellij.testFramework.PsiTestUtil
import com.intellij.testFramework.TestModeFlags
import com.intellij.testFramework.builders.EmptyModuleFixtureBuilder
import com.intellij.testFramework.fixtures.CodeInsightFixtureTestCase
import org.jetbrains.kotlin.idea.highlighter.KotlinHighlightingColors as Colors
import org.jetbrains.kotlin.psi.KtFile
import java.io.File
import java.nio.file.Files

class WebStormTest : CodeInsightFixtureTestCase<EmptyModuleFixtureBuilder<*>>() {
    fun testKotlinAndVue() {
        val build = ApplicationInfo.getInstance().build
        assertEquals("WS", build.productCode)
        assertNotNull(PluginManagerCore.getPlugin(PluginId.getId("com.evil-kt.kjs.webstorm")))
        for (id in listOf("org.jetbrains.kotlin", "com.intellij.java", "dev.dotktr")) {
            assertNull(PluginManagerCore.getPlugin(PluginId.getId(id)))
        }
        val file = myFixture.configureByText("Book.kt", "data class Book(val title: String)") as KtFile
        assertEquals("Book", file.declarations.single().name)
        assertNotNull(file.fileType.icon)
        val syntax = SyntaxHighlighterFactory.getSyntaxHighlighter(file.language, project, file.virtualFile)
        val lexer = syntax.highlightingLexer
        lexer.start("fun main() {}")
        assertEquals("fun", lexer.tokenText)
        assertTrue(syntax.getTokenHighlights(lexer.tokenType!!).isNotEmpty())
        val vue = myFixture.configureByText("App.vue", "<template>{{ title }}</template>")
        assertEquals("Vue.js", vue.fileType.name)
        println("PASS $build: ${file.javaClass.name} + ${vue.javaClass.name}")
    }

    private fun withSources(run: (File) -> Unit) {
        val sample = File(checkNotNull(System.getProperty("kjs.sample")) { "Set -PkjsSample to KVUE-SFC-Playground" })
        val dir = myFixture.tempDirFixture.findOrCreateDir("")
        val root = File(dir.path)
        for (name in listOf("kotlin.json","package.json")) sample.resolve(name).copyTo(root.resolve(name))
        root.resolve("src").mkdir()
        for (name in listOf("Users.vue", "Labels.vue")) {
            root.resolve("src/$name").writeText(checkNotNull(javaClass.getResource("/$name")).readText().replace("\r\n","\n"))
        }
        root.resolve("src/App.vue").writeText("""<script setup lang="ts">const title = "hello"</script>
            <template>{{ title }}</template>""")
        root.resolve("src/Book.kt").writeText("data class Book(val title: String, val author: String)\nfun label(book: Book) = book.")
        // The JS resolver follows the fixture's symlink to the real .d.ts files.
        val dependencies = sample.resolve("node_modules").toPath().toRealPath()
        VfsRootAccess.allowRootAccess(testRootDisposable, dependencies.toString())
        val link = Files.createSymbolicLink(root.resolve("node_modules").toPath(), dependencies)
        try {
            VfsUtil.markDirtyAndRefresh(false,true,true,dir)
            PsiTestUtil.addExcludedRoot(myModule, checkNotNull(dir.findChild("node_modules")))
            run(root)
        } finally { Files.deleteIfExists(link) }
    }

    private fun open(name: String) {
        myFixture.configureFromExistingVirtualFile(checkNotNull(myFixture.tempDirFixture.getFile("src/$name")))
    }

    private fun awaitAnalysis() {
        val deadline = System.nanoTime() + 30_000_000_000
        while (project.service<Documents>().current(myFixture.file) == null) {
            check(System.nanoTime() < deadline) { "No live snapshot for ${myFixture.file.virtualFile}" }
            PlatformTestUtil.dispatchAllInvocationEventsInIdeEventQueue()
            Thread.sleep(20)
        }
    }

    fun testKotlinEditor() = withSources {
        open("Book.kt")
        val action = ActionManager.getInstance().getAction("kjs.WebStorm.Analyze")
        assertTrue(myFixture.testAction(checkNotNull(action)).isEnabledAndVisible)
        awaitAnalysis()
        val editor = myFixture.editor
        editor.caretModel.moveToOffset(editor.document.textLength)
        val names = myFixture.complete(CompletionType.BASIC,1).orEmpty().map { it.lookupString }
        assertContainsElements(names,"author","title")
        println("PASS .kt members: $names")
    }

    private fun awaitPopup(member: String) {
        PlatformTestUtil.waitWithEventsDispatching("Missing popup for $member", {
            member in myFixture.lookupElementStrings.orEmpty()
        }, 10)
    }

    fun testVueAutoStart() = withSources {
        open("Users.vue")
        val file = myFixture.file
        PlatformTestUtil.waitWithEventsDispatching("Opening a Kotlin SFC should start kjs", {
            project.getServiceIfCreated(Documents::class.java)?.current(file) != null
        }, 10)
        assertEmpty(project.service<Documents>().current(file)!!.errors)
        val action = ActionManager.getInstance().getAction("kjs.WebStorm.Analyze")
        assertFalse(myFixture.testAction(checkNotNull(action)).isEnabledAndVisible)
        FileEditorManager.getInstance(project).closeFile(file.virtualFile)
        PlatformTestUtil.dispatchAllInvocationEventsInIdeEventQueue()
        assertNull(project.service<Documents>().current(file))
        open("Users.vue")
        awaitAnalysis()
    }

    fun testVueProjectTrust() = withSources {
        // Platform tests otherwise treat every temporary project as trusted.
        val key = TrustedProjects.TRUST_HEADLESS_DISABLED_PROPERTY
        val previous = System.setProperty(key, "false")
        try {
            TrustedProjects.setProjectTrusted(project, false)
            assertFalse(TrustedProjects.isProjectTrusted(project))
            open("Users.vue")
            val documents = project.service<Documents>()
            assertNull(documents.current(myFixture.file))
            TrustedProjects.setProjectTrusted(project, true)
            awaitAnalysis()
            TrustedProjects.setProjectTrusted(project, false)
            assertNull(documents.editorView(myFixture.file))
            assertNull(documents.current(myFixture.file))
        } finally {
            if (previous == null) System.clearProperty(key) else System.setProperty(key, previous)
        }
    }

    fun testVueScriptDetection() {
        fun accepts(text: String) = isKotlinVue(myFixture.configureByText("Check.vue", text))
        assertTrue(accepts("<script lang='kotlin'>val n = 1</script>"))
        assertTrue(accepts("<template/>\n<script\nlang = 'kjs' setup>val n = 1</script>"))
        assertFalse(accepts("<!-- <script lang='kotlin'> -->\n<script setup lang='ts'>const n = 1</script>"))
        assertFalse(accepts("<template><script lang='kotlin'>val n = 1</script></template>"))
        assertFalse(accepts("<script>const s = \"<script lang='kotlin'>\"</script>"))
        assertFalse(accepts("<script lang='kotlin' src='./external.kt'></script>"))
        assertFalse(accepts("<script lang='kjs'>val n = 1</script><script setup lang='js'>const x = 2</script>"))
        assertFalse(accepts("<script :lang='kotlin'></script>"))
        assertFalse(accepts("<script lang='kotlinx'></script>"))
    }

    fun testUnsavedVueLangSwitch() = withSources { root ->
        open("App.vue")
        val file = myFixture.file
        val doc = myFixture.editor.document
        val original = doc.text
        val manager = InjectedLanguageManager.getInstance(project)
        val documents = project.service<Documents>()
        fun edit(source: String) {
            WriteCommandAction.runWriteCommandAction(project) { doc.setText(source) }
            PsiDocumentManager.getInstance(project).commitAllDocuments()
        }
        assertFalse(isKotlinVue(file))
        val kotlin = "<script\n  lang='kjs' setup>val title = \"hello\"</script>\n<template>{{ title }}</template>"
        edit(kotlin)
        awaitAnalysis()
        assertEmpty(documents.current(file)!!.errors)
        assertTrue(manager.findInjectedElementAt(file, kotlin.lastIndexOf("title"))?.containingFile is KtFile)
        edit(original)
        assertNull(documents.editorView(file))
        assertFalse(manager.findInjectedElementAt(file, original.lastIndexOf("title"))?.containingFile is KtFile)
        edit(kotlin.replace("lang='kjs'", "lang='kotlin'"))
        awaitAnalysis()
        assertTrue(manager.findInjectedElementAt(file, doc.text.lastIndexOf("title"))?.containingFile is KtFile)
        assertEquals(original, root.resolve("src/App.vue").readText())
    }

    fun testVueNpmAlias() = withSources { root ->
        open("Labels.vue")
        val editor = myFixture.editor
        val file = myFixture.file
        val doc = editor.document
        val original = doc.text
        val imports = "import npm.vue.capitalize as titleCase"
        fun edit(text: String) {
            WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
            PsiDocumentManager.getInstance(project).commitAllDocuments()
            awaitAnalysis()
        }
        fun checkFunction(name: String, exported: String) {
            assertEmpty(project.service<Documents>().current(file)!!.errors)
            assertEmpty(myFixture.doHighlighting(HighlightSeverity.ERROR))
            editor.caretModel.moveToOffset(doc.text.indexOf("$name(") + 1)
            val injected = InjectedLanguageEditorUtil.getEditorForInjectedLanguageNoCommit(editor, file)
            val target = GotoDeclarationAction.findAllTargetElements(project, injected, injected.caretModel.offset).single()
            val dts = root.resolve("node_modules/@vue/shared/dist/shared.d.ts")
            assertEquals(dts.canonicalFile, File(target.containingFile.virtualFile.path).canonicalFile)
            assertEquals(exported, target.text)
        }
        fun checkMissing(name: String) {
            val start = doc.text.indexOf("$name(")
            val errors = myFixture.doHighlighting(HighlightSeverity.ERROR)
            assertTrue(errors.any { it.startOffset == start && it.endOffset == start + name.length &&
                it.description?.startsWith("kjs:") == true })
        }
        awaitAnalysis()
        checkFunction("titleCase", "capitalize")
        edit(original.replace("titleCase(label.title)", "missingFunction(label.title)"))
        checkMissing("missingFunction")
        edit(original.replace("capitalize as", "doesNotExist as"))
        checkMissing("titleCase")
        edit(original.replace(imports, ""))
        checkMissing("titleCase")
        edit(original.replace("capitalize", "camelize").replace("titleCase", "camelCase"))
        checkFunction("camelCase", "camelize")
        assertEquals(original, root.resolve("src/Labels.vue").readText())
    }

    fun testVueTypeScriptNavigation() = withSources { root ->
        open("Users.vue")
        val editor = myFixture.editor
        val file = myFixture.file
        val doc = editor.document
        val text = doc.text
        val dts = root.resolve("node_modules/@vue/reactivity/dist/reactivity.d.ts")
        val definitions = dts.readText().replace("\r\n", "\n")
        fun awaitLinks() {
            val documents = project.service<Documents>()
            val signatures = checkNotNull(documents.current(file)).signatures
            assertNotEmpty(signatures)
            PlatformTestUtil.waitWithEventsDispatching("Missing TS declarations for $signatures", {
                signatures.all { documents.declaration(file, it) != null }
            }, 15)
        }
        fun jump(needle: String): PsiElement? {
            val at = doc.text.indexOf(needle)
            check(at >= 0)
            editor.caretModel.moveToOffset(at + 1)
            val injected = InjectedLanguageEditorUtil.getEditorForInjectedLanguageNoCommit(editor, file)
            return GotoDeclarationAction.findAllTargetElements(project, injected, injected.caretModel.offset).singleOrNull()
        }
        fun expectVue(needle: String, name: String) {
            val target = checkNotNull(jump(needle)) { "No declaration for $needle" }
            assertEquals(dts.canonicalFile, File(target.containingFile.virtualFile.path).canonicalFile)
            assertEquals(name, target.text)
            assertEquals(definitions.indexOf("function $name<") + "function ".length, target.textOffset)
        }
        fun edit(source: String) {
            WriteCommandAction.runWriteCommandAction(project) { doc.setText(source) }
            PsiDocumentManager.getInstance(project).commitAllDocuments()
            awaitAnalysis()
        }

        awaitAnalysis()
        awaitLinks()
        expectVue("ref(\"\"", "ref")
        expectVue("ref<String?>", "ref")
        val alias = text.replace("import com.IceCreamQAQ.KVUE.*",
            "import com.IceCreamQAQ.KVUE.ref as state\nimport com.IceCreamQAQ.KVUE.shallowRef")
            .replace("by ref(\"\"", "by state(\"\"").replace("by ref<String?>", "by shallowRef<String?>")
        edit(alias)
        awaitLinks()
        expectVue("state(\"\"", "ref")
        expectVue("shallowRef<String?>", "shallowRef")

        val local = text.replace("var query by ref(\"\")", "fun ref(s: String) = s\nval query = ref(\"local\")")
        edit(local)
        val target = checkNotNull(jump("ref(\"local\""))
        val manager = InjectedLanguageManager.getInstance(project)
        assertSame(file, manager.getTopLevelFile(target))
        assertEquals(local.indexOf("fun ref") + 4, manager.injectedToHost(target, target.textOffset))
        assertEquals(text, root.resolve("src/Users.vue").readText())
    }

    fun testReexportedDeclarations() = withSources { root ->
        // Resolve from the component, not from the plugin or the project root.
        val pkg = root.resolve("src/node_modules/kjs-nav-fixture")
        pkg.mkdirs()
        pkg.resolve("package.json").writeText("""{"name":"kjs-nav-fixture","types":"index.d.ts"}""")
        pkg.resolve("index.d.ts").writeText("export { actual as state } from './implementation'")
        val file = pkg.resolve("implementation.d.ts")
        val source = "// 状态 📚\r\nexport declare function actual(value: string): void\r\n"
        file.writeText(source)
        val alias = "typeof import('kjs-nav-fixture').state"
        val missing = "typeof import('kjs-nav-fixture').absent"
        val malformed = "typeof import('unclosed"
        val results = jsDeclarations(root, root.resolve("src/Users.vue"), listOf(malformed, alias, missing))
        val target = checkNotNull(results[alias])
        assertEquals(file.canonicalFile, File(target.file).canonicalFile)
        assertEquals("actual", target.identifier)
        assertEquals(source.replace("\r\n", "\n").indexOf("actual"), target.offset)
        assertNull(results[malformed])
        assertNull(results[missing])
    }

    fun testVueHighlighting() = withSources {
        myFixture.enableInspections(JSUnresolvedReferenceInspection(), JSDeprecatedSymbolsInspection())
        open("Users.vue")
        fun jsProblems() = myFixture.doHighlighting(HighlightSeverity.WEAK_WARNING).filter {
            it.inspectionToolId in setOf("JSUnresolvedReference", "JSDeprecatedSymbols")
        }
        awaitAnalysis()
        assertEmpty(jsProblems())
        val editor = myFixture.editor
        val text = editor.document.text
        val marks = DocumentMarkupModel.forDocument(editor.document, project, false).allHighlighters
        fun keys(at: String) = marks.filter { it.startOffset == text.indexOf(at) }.mapNotNull { it.textAttributesKey }
        for (region in project.service<Documents>().editorView(myFixture.file)!!.model.regions) {
            val inside = marks.filter { it.startOffset >= region.start && it.endOffset <= region.end }
            assertFalse(inside.any { it.textAttributesKey?.externalName?.startsWith("JS.") == true })
            assertFalse(inside.any { it.textAttributesKey?.externalName?.endsWith("INJECTED_LANGUAGE_FRAGMENT") == true })
        }
        assertContainsElements(keys("import com."), Colors.KEYWORD)
        assertContainsElements(keys("data class"), Colors.KEYWORD)
        assertContainsElements(keys("by ref"), Colors.KEYWORD)
        assertContainsElements(keys("User(val"), Colors.CLASS)
        assertContainsElements(keys("choose(user: User)"), Colors.FUNCTION_DECLARATION)
        assertContainsElements(keys("choose(user)"), Colors.FUNCTION_CALL)
        assertContainsElements(keys("name.contains"), Colors.INSTANCE_PROPERTY)
        assertContainsElements(keys("name }}"), Colors.INSTANCE_PROPERTY)

        fun edit(source: String) {
            WriteCommandAction.runWriteCommandAction(project) { editor.document.setText(source) }
            PsiDocumentManager.getInstance(project).commitAllDocuments()
            awaitAnalysis()
        }
        val bad = text.replace(":title=\"user.nickname\"", ":title=\"user.unknown\"")
        edit(bad)
        assertEmpty(jsProblems())
        assertTrue(myFixture.doHighlighting(HighlightSeverity.ERROR).any {
            it.startOffset == bad.indexOf("unknown") && it.description?.startsWith("kjs:") == true
        })

        // The same enabled SFC can explicitly keep its template in JS.
        edit(text.replace("<template>", "<template expressions=\"js\">"))
        assertTrue(jsProblems().any { it.text == "query" })
    }

    fun testImmediateVueMembers() = withSources {
        open("Users.vue")
        awaitAnalysis()
        myFixture.doHighlighting()
        val editor = myFixture.editor
        val doc = editor.document
        val text = doc.text
        val caret = text.indexOf("{{ user.name }}") + "{{ user.".length
        editor.caretModel.moveToOffset(caret + "name".length)
        repeat("name".length) { myFixture.performEditorAction(IdeActions.ACTION_EDITOR_BACKSPACE) }
        PsiDocumentManager.getInstance(project).commitAllDocuments()
        assertEquals(text.replace("{{ user.name }}", "{{ user. }}"), doc.text)
        assertNull(project.service<Documents>().current(myFixture.file))

        // Ask before the debounced Node/FIR analysis can publish this version.
        val items = myFixture.complete(CompletionType.BASIC, 1).orEmpty()
        val names = items.map { it.lookupString }
        assertContainsElements(names, "id", "name", "nickname")
        assertFalse("hasOwnProperty" in names)
        awaitAnalysis()
        myFixture.lookup.currentItem = items.first { it.lookupString == "nickname" }
        myFixture.finishLookup('\n')
        PsiDocumentManager.getInstance(project).commitAllDocuments()
        assertEquals(text.replace("{{ user.name }}", "{{ user.nickname }}"), doc.text)

        repeat(".nickname".length) { myFixture.performEditorAction(IdeActions.ACTION_EDITOR_BACKSPACE) }
        myFixture.type(".n")
        val filtered = myFixture.complete(CompletionType.BASIC, 1).orEmpty().map { it.lookupString }
        assertContainsElements(filtered, "name", "nickname")
        assertFalse("id" in filtered)
        myFixture.lookup.hideLookup(true)
    }

    fun testVueMemberPopup() = withSources {
        open("Users.vue")
        awaitAnalysis()
        val editor = myFixture.editor
        val doc = editor.document
        val caret = doc.text.indexOf("{{ user.name }}") + "{{ user.".length
        TestModeFlags.set(CompletionAutoPopupHandler.ourTestingAutopopup, true, testRootDisposable)
        editor.caretModel.moveToOffset(caret + "name".length)
        repeat("name".length) { myFixture.performEditorAction(IdeActions.ACTION_EDITOR_BACKSPACE) }
        awaitPopup("nickname")
        myFixture.lookup.hideLookup(true)

        // Change the declaration before typing a dot. Don't reuse the old
        // members, and don't require a second invocation after FIR finishes.
        myFixture.performEditorAction(IdeActions.ACTION_EDITOR_BACKSPACE)
        val name = doc.text.indexOf("val nickname:") + 4
        WriteCommandAction.runWriteCommandAction(project) {
            doc.replaceString(name, name + "nickname".length, "screenName")
        }
        myFixture.type('.')
        assertNull(project.service<Documents>().editorView(myFixture.file)?.members?.get(caret - 1))
        awaitPopup("screenName")
        assertFalse("nickname" in myFixture.lookupElementStrings.orEmpty())
        myFixture.lookup.hideLookup(true)
    }

    fun testVueDotDuringFirstAnalysis() = withSources {
        open("Users.vue")
        val editor = myFixture.editor
        val doc = editor.document
        val dot = doc.text.indexOf("{{ user.name }}") + "{{ user".length
        TestModeFlags.set(CompletionAutoPopupHandler.ourTestingAutopopup, true, testRootDisposable)
        editor.caretModel.moveToOffset(dot + ".name".length)
        repeat(".name".length) { myFixture.performEditorAction(IdeActions.ACTION_EDITOR_BACKSPACE) }
        myFixture.type('.')
        awaitPopup("nickname")
        assertFalse("hasOwnProperty" in myFixture.lookupElementStrings.orEmpty())
        myFixture.lookup.hideLookup(true)

        // A new receiver invalidates the candidates. Leaving the expression
        // before the fresh results arrive must not open another lookup.
        myFixture.performEditorAction(IdeActions.ACTION_EDITOR_BACKSPACE)
        myFixture.type("s.")
        assertTrue(project.service<Documents>().editorView(myFixture.file)!!.members.isEmpty())
        editor.caretModel.moveToOffset(0)
        awaitAnalysis()
        assertContainsElements(project.service<Documents>().current(myFixture.file)!!.members[dot + 1].orEmpty(), "size")
        assertNull(myFixture.lookup)

        val lang = doc.text.indexOf("lang=\"kotlin\"") + "lang=\"".length
        WriteCommandAction.runWriteCommandAction(project) {
            doc.replaceString(lang, lang + "kotlin".length, "ts")
        }
        assertNull(project.service<Documents>().editorView(myFixture.file))
    }

    fun testVueEditor() = withSources { root ->
        open("Users.vue")
        val model = project.service<Documents>()
        val file = myFixture.file
        val editor = myFixture.editor
        val doc = editor.document
        val text = doc.text
        val manager = InjectedLanguageManager.getInstance(project)
        fun edit(value: String) {
            WriteCommandAction.runWriteCommandAction(project) { doc.setText(value) }
            PsiDocumentManager.getInstance(project).commitAllDocuments()
            assertNull(model.current(file))
            awaitAnalysis()
        }
        awaitAnalysis()
        assertEmpty(model.current(file)!!.errors)
        val fragments = listOf("data class User","user in users","user.name","choose(user)").map {
            manager.findInjectedElementAt(file,text.indexOf(it))?.containingFile
        }
        println("Kotlin injection: "+fragments.map { it?.javaClass?.name })
        assertTrue(fragments.first() is KtFile && fragments.all { it === fragments.first() })
        editor.caretModel.moveToOffset(text.indexOf("{{ user.name }}")+9)
        val injected = InjectedLanguageEditorUtil.getEditorForInjectedLanguageNoCommit(editor,file)
        val target = GotoDeclarationAction.findAllTargetElements(project,injected,injected.caretModel.offset).single()
        assertSame(file,manager.getTopLevelFile(target))
        assertEquals(text.indexOf("val name:")+4,manager.injectedToHost(target,target.textOffset))
        val changed = text.replace("nickname","screenName").replace("{{ user.name }}","{{ user. }}")
        edit(changed)
        assertTrue(FileDocumentManager.getInstance().isDocumentUnsaved(doc))
        editor.caretModel.moveToOffset(changed.indexOf("{{ user. }}")+8)
        val items = myFixture.complete(CompletionType.BASIC,1).orEmpty()
        val names = items.map { it.lookupString }
        println("Draft members: "+names.take(12))
        assertContainsElements(names,"screenName","name")
        assertFalse("nickname" in names)
        myFixture.lookup.currentItem = items.first { it.lookupString == "screenName" }
        myFixture.finishLookup('\n')
        PsiDocumentManager.getInstance(project).commitAllDocuments()
        val accepted = changed.replace("{{ user. }}","{{ user.screenName }}")
        assertEquals(accepted,doc.text)
        awaitAnalysis()
        val invalid = text.replace("{{ user.name }}","{{ user.unknown }}")
        edit(invalid)
        val errors = myFixture.doHighlighting(HighlightSeverity.ERROR)
        println("Errors: "+errors.map { it.startOffset to it.description })
        val at = invalid.indexOf("unknown")
        assertTrue(errors.any { it.startOffset == at && it.endOffset == at+7 && it.description?.startsWith("kjs:") == true })
        myFixture.performEditorAction(IdeActions.ACTION_UNDO)
        PsiDocumentManager.getInstance(project).commitAllDocuments()
        assertEquals(accepted,doc.text)
        awaitAnalysis()
        assertEmpty(myFixture.doHighlighting(HighlightSeverity.ERROR))
        edit(text)
        assertEmpty(myFixture.doHighlighting(HighlightSeverity.ERROR))
        assertEquals(text, root.resolve("src/Users.vue").readText())
        val ordinary = root.resolve("src/App.vue")
        assertNull(projectSource(root, ordinary, ordinary.readText()))
        open("App.vue")
        assertNull(model.current(myFixture.file))
        println("PASS undo and TypeScript Vue passthrough")
    }
}
