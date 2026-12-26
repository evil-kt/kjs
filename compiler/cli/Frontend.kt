package dev.kjs.cli

import java.util.ServiceLoader
import org.jetbrains.kotlin.cli.pipeline.*
import org.jetbrains.kotlin.cli.pipeline.web.WebFrontendPipelineArtifact
import org.jetbrains.kotlin.fir.declarations.FirFile

// The dev runner and -Xplugin are cached independently. A host can opt in
// to the same source and generated-file phases without loading the runner
// into a normal CLI or IDEA session.
interface Frontend {
    val frontend:PipelinePhase<ConfigurationPipelineArtifact,WebFrontendPipelineArtifact>
    val generated:PipelinePhase<WebFrontendPipelineArtifact,WebFrontendPipelineArtifact>
    fun prepare(files:List<FirFile>,clean:List<FirFile>)
    companion object {
        fun load():Frontend? = if (System.getenv("KJS_FIR_BINDINGS")==null) null
            else ServiceLoader.load(Frontend::class.java).single()
    }
}
