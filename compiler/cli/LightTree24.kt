package dev.kjs.query

import org.jetbrains.kotlin.KtSourceFile
import org.jetbrains.kotlin.KtSourceElement
import org.jetbrains.kotlin.fir.FirElement
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.declarations.FirFile
import org.jetbrains.kotlin.fir.references.FirResolvedErrorReference
import org.jetbrains.kotlin.fir.visitors.FirVisitorVoid
import org.jetbrains.kotlin.diagnostics.DiagnosticReporter
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.pipeline.buildFirViaLightTree

internal fun FirSession.readSourceFiles(files: Collection<KtSourceFile>, reporter: DiagnosticReporter) =
    buildFirViaLightTree(files, reporter, null)

internal fun diagnosticReceiver(value: Any?) = value as? org.jetbrains.kotlin.fir.types.ConeKotlinType

// 2.4's wrong-receiver diagnostic includes only the rejected candidate.
// Recover the use-site type from resolved FIR on failed compilations.
@OptIn(org.jetbrains.kotlin.fir.expressions.UnresolvedExpressionTypeAccess::class)
internal fun missingReceivers(files: List<FirFile>): Map<KtSourceElement,String> {
    val result=mutableMapOf<KtSourceElement,String>()
    val visitor=object:FirVisitorVoid() {
        override fun visitElement(element:FirElement) {
            if (element is FirPropertyAccessExpression && element.calleeReference is FirResolvedErrorReference &&
                element.propertySymbol()?.rowKeyOrNull()!=null) {
                val name=element.explicitReceiver?.coneTypeOrNull?.diagnosticName()
                if(name!=null) {
                    element.source?.let { result[it]=name }
                    element.calleeReference.source?.let { result[it]=name }
                }
            }
            element.acceptChildren(this)
        }
    }
    files.forEach { it.accept(visitor) }
    return result
}
