package dev.kjs.webstorm

import com.intellij.codeInsight.completion.CompletionType
import com.intellij.codeInsight.navigation.actions.GotoDeclarationAction
import com.intellij.ide.plugins.PluginManagerCore
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.IdeActions
import com.intellij.openapi.application.ApplicationInfo
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.components.service
import com.intellij.openapi.extensions.PluginId
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileTypes.SyntaxHighlighterFactory
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.impl.source.tree.injected.InjectedLanguageEditorUtil
import com.intellij.testFramework.PlatformTestUtil
import com.intellij.testFramework.PsiTestUtil
import com.intellij.testFramework.builders.EmptyModuleFixtureBuilder
import com.intellij.testFramework.fixtures.CodeInsightFixtureTestCase
import org.jetbrains.kotlin.psi.KtFile
import java.io.File
import java.nio.file.Files

class WebStormTest : CodeInsightFixtureTestCase<EmptyModuleFixtureBuilder<*>>() {
    fun testKotlinAndVue() {
        val build = ApplicationInfo.getInstance().build
        assertEquals("WS", build.productCode)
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
        root.resolve("src/Users.vue").writeText(checkNotNull(javaClass.getResource("/Users.vue")).readText().replace("\r\n","\n"))
        root.resolve("src/App.vue").writeText("""<script setup lang="ts">const title = "hello"</script>
            <template>{{ title }}</template>""")
        root.resolve("src/Book.kt").writeText("data class Book(val title: String, val author: String)\nfun label(book: Book) = book.")
        val link = Files.createSymbolicLink(root.resolve("node_modules").toPath(), sample.resolve("node_modules").toPath())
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

    private fun enable() {
        val action = ActionManager.getInstance().getAction("kjs.WebStorm.Analyze")
        assertTrue(myFixture.testAction(checkNotNull(action)).isEnabledAndVisible)
        awaitAnalysis()
    }

    fun testKotlinEditor() = withSources {
        open("Book.kt")
        enable()
        val editor = myFixture.editor
        editor.caretModel.moveToOffset(editor.document.textLength)
        val names = myFixture.complete(CompletionType.BASIC,1).orEmpty().map { it.lookupString }
        assertContainsElements(names,"author","title")
        println("PASS .kt members: $names")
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
        enable()
        assertEmpty(model.current(file)!!.report.errors)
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
