package dev.kjs.query

import dev.kjs.cli.Frontend
import org.jetbrains.kotlin.KtSourceElement
import org.jetbrains.kotlin.fir.declarations.FirFile
import org.jetbrains.kotlin.cli.common.fir.FirDiagnosticsCompilerResultsReporter
import org.jetbrains.kotlin.cli.common.messages.*
import org.jetbrains.kotlin.diagnostics.*
import org.jetbrains.kotlin.diagnostics.impl.BaseDiagnosticsCollector
import org.jetbrains.kotlin.fir.types.*

// Match the compiler's own rendered message and position. Forward every
// diagnostic once with its original severity, source range and exit status.
internal class CompilerMessages(private val output:MessageCollector):Frontend.Messages(output) {
    private data class Key(val file:String,val line:Int,val column:Int,val message:String)
    private val replacements=mutableMapOf<Key,String>()
    private fun key(loc:CompilerMessageSourceLocation,text:String)=Key(loc.path,loc.line,loc.column,text)

    override fun collect(diagnostics:BaseDiagnosticsCollector,files:List<FirFile>) {
        val receivers=missingReceivers(files)
        val reporter=FirDiagnosticsCompilerResultsReporter
        reporter.reportByFile(diagnostics) { diagnostic,position ->
            if (position!=null && diagnostic.severity==Severity.ERROR) {
                val capture=object:MessageCollector by MessageCollector.NONE {
                    override fun report(severity:CompilerMessageSeverity,message:String,location:CompilerMessageSourceLocation?) {
                        val element=(diagnostic as? KtDiagnosticWithSource)?.element as? KtSourceElement
                        val receiver=receivers[element]
                        val text=if (receiver!=null && "receiver type mismatch" in message)
                            "$message Actual receiver type is '$receiver'." else message
                        val next=render(text,diagnostic)
                        if(next!=message) replacements[key(position,message)]=next
                    }
                }
                reporter.reportDiagnosticToMessageCollector(diagnostic,position,capture,false)
            }
        }
    }
    override fun report(severity:CompilerMessageSeverity,message:String,location:CompilerMessageSourceLocation?) {
        val detail=if(location==null || !severity.isError) null else replacements[key(location,message)]
        output.report(severity,detail ?: message,location)
    }
    private fun render(message:String,d:KtDiagnostic):String {
        val args=when (d) {
            is KtDiagnosticWithParameters1<*> -> listOf(d.a)
            is KtDiagnosticWithParameters2<*,*> -> listOf(d.a,d.b)
            is KtDiagnosticWithParameters3<*,*,*> -> listOf(d.a,d.b,d.c)
            is KtDiagnosticWithParameters4<*,*,*,*> -> listOf(d.a,d.b,d.c,d.d)
            else -> emptyList()
        }
        val types=args.mapNotNull { it as? ConeKotlinType ?: diagnosticReceiver(it) }
        val ordered=if ("actual type" in message && types.size==2) types.reversed() else types
        var text=message
        for (type in ordered) {
            val id=type.classId?.takeIf { it.projected() } ?: continue
            val view=type.effectiveView(Inference.cli.projection)
            val name=view?.registry?.named?.label(view.id) ?: view?.summary() ?: type.diagnosticName()
            val full=id.asSingleFqName().asString()
            if(full in text) text=text.replaceFirst(full,name)
            else if (id.shortClassName==inferId.shortClassName) text=text.replaceFirst("jsinfer",name)
        }
        return diagnosticWithPath(text,d)
    }
}
