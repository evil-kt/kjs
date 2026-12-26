package dev.kjs.query

import org.jetbrains.kotlin.KtSourceFile
import org.jetbrains.kotlin.KtSourceElement
import org.jetbrains.kotlin.fir.declarations.FirFile
import org.jetbrains.kotlin.diagnostics.DiagnosticReporter
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.pipeline.buildFirViaLightTree
import org.jetbrains.kotlin.fir.types.ConeReceiverInfo

internal fun FirSession.readSourceFiles(files: Collection<KtSourceFile>, reporter: DiagnosticReporter) =
    buildFirViaLightTree(files, reporter, false, null)

internal fun diagnosticReceiver(value: Any?) = (value as? ConeReceiverInfo)?.type

internal fun missingReceivers(files: List<FirFile>): Map<KtSourceElement,String> = emptyMap()
