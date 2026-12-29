@file:OptIn(org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)

package dev.kjs.query

import dev.evilkt.kmr.k2.FirSnapshots
import dev.evilkt.kmr.type.ClassDeclaration
import dev.evilkt.kmr.type.Declaration
import dev.evilkt.kmr.type.FunctionDeclaration
import dev.evilkt.kmr.type.PropertyDeclaration
import org.jetbrains.kotlin.fir.declarations.FirFile
import org.jetbrains.kotlin.fir.declarations.FirRegularClass
import org.jetbrains.kotlin.fir.declarations.FirProperty
import java.io.File

/** Extract the same declaration IDs as other KMR hosts in the existing JS session.
 * The temporary report is consumed by the editor import, never embedded into JS or KLIB. */
internal class KmrCapture : FirObserver {
    override fun capture(module: String, files: List<FirFile>, output: String) {
        val report = File(output)
        val paths = report.readLines().associateBy { File(it).canonicalPath }
        val snapshot = FirSnapshots.capture(module,files) { file ->
            file.sourceFile?.path?.let { paths[File(it).canonicalPath] }
        }
        // Match the JS entry by spelling, but keep the original Kotlin key
        // even if @JsName fixed a different external spelling.
        val visible = mutableMapOf<String,String>()
        for (file in files) for (owner in file.declarations.filterIsInstance<FirRegularClass>()) {
            for (property in owner.declarations.filterIsInstance<FirProperty>()) {
                val name = property.publicJsName(file.moduleData.session) ?: continue
                val id = property.symbol.callableId ?: continue
                visible[id.asSingleFqName().asString()] = name
            }
        }
        val facts = mutableListOf<String>()
        fun visit(declaration: Declaration, owner: String) {
            val kind = when (declaration) {
                is ClassDeclaration -> "class"
                is PropertyDeclaration -> "property"
                is FunctionDeclaration -> "function"
                else -> return
            }
            val site = snapshot.origins[declaration.id] ?: return
            val name = if (kind=="property") visible[declaration.id.key] ?: declaration.name else declaration.name
            val values = listOf(site.path,owner,kind,name,declaration.id.key,declaration.name)
            facts += values.joinToString(",", "[", "]", transform = ::quote)
            if (declaration is ClassDeclaration && owner.isEmpty()) {
                declaration.declarations.forEach { visit(it,declaration.name) }
            }
        }
        for (file in snapshot.files) file.exports.forEach { visit(it.declaration,"") }
        report.writeText(facts.joinToString(",", "[", "]"))
    }
}
