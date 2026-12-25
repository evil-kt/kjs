@file:OptIn(org.jetbrains.kotlin.analysis.api.KaExperimentalApi::class)
package dev.kjs.query

import com.intellij.openapi.application.EDT
import com.intellij.openapi.application.readAction
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.jetbrains.kotlin.analysis.api.components.KaDiagnosticCheckerFilter
import org.jetbrains.kotlin.analysis.api.components.collectDiagnostics
import org.jetbrains.kotlin.analysis.api.diagnostics.KaSeverity
import org.jetbrains.kotlin.analysis.api.session.analyze
import org.jetbrains.kotlin.psi.KtFile
import java.io.File

internal suspend fun verifyProjectionDiagnostics(project:Project,root:File) {
    val input = root.resolve("src/Use.kt")
    val vf = checkNotNull(LocalFileSystem.getInstance().refreshAndFindFileByIoFile(input))
    val file = readAction { PsiManager.getInstance(project).findFile(vf) as KtFile }
    val manager = PsiDocumentManager.getInstance(project)
    val doc = readAction { checkNotNull(manager.getDocument(file)) }
    val clean = doc.text
    val bad = root.resolve("edits.txt").readLines().joinToString("\n    ")
    suspend fun edit(text:String) = withContext(Dispatchers.EDT) {
        WriteCommandAction.runWriteCommandAction(project) { doc.setText(text) }
        manager.commitDocument(doc)
    }
    suspend fun errors() = readAction {
        analyze(file) {
            file.collectDiagnostics(KaDiagnosticCheckerFilter.EXTENDED_AND_COMMON_CHECKERS)
                .filter { it.severity==KaSeverity.ERROR }
                .map { d -> Triple(d.factoryName,d.textRanges.map { doc.getText(it) },d.defaultMessage) }
        }
    }
    val good = errors()
    check(good.isEmpty()) { good }
    try {
        edit(clean.replace("// edits",bad))
        val issues = errors()
        issues.forEach { println("[diagnostics] $it") }
        check(issues.size==7)
        check(issues.none { (_,_,message) -> "jsinfer" in message || "row_" in message || "lazy_" in message })
        val missing=issues.single { it.first=="UNRESOLVED_REFERENCE" }
        check(missing.second==listOf("email") && "user.address.postal.email" in missing.third)
        check("code: String" in missing.third && "rank: Double" in missing.third)
        val objects=issues.single { "peer.address.postal" in it.third }
        check(objects.first=="ASSIGNMENT_TYPE_MISMATCH" && "user.address.postal" in objects.third)
        check("code: Double" in objects.third && "code: String" in objects.third)
        check(issues.any { "user.address.postal.code" in it.third && "Int" in it.third && "String" in it.third })
        check(issues.any { "user.address.postal.rank" in it.third && "Boolean" in it.third && "Double" in it.third })
        check(issues.any { "held" in it.second && "TS2345" in it.third && "fixed length" in it.third })
        check(issues.any { "normal" in it.second && "String" in it.third && "[" !in it.third })
        check(issues.any { "zip: expected String, actual Double" in it.third && "destination ← incoming" in it.third })
    } finally { edit(clean) }
    check(errors().isEmpty() && input.readText()==clean)
}
