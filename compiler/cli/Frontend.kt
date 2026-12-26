package dev.kjs.cli

import java.util.ServiceLoader
import org.jetbrains.kotlin.cli.pipeline.*
import org.jetbrains.kotlin.cli.pipeline.web.WebFrontendPipelineArtifact
import org.jetbrains.kotlin.fir.declarations.FirFile

// The dev runner and -Xplugin are cached independently. Require the same
// source and generated-file phases as the standalone CLI.
interface Frontend {
    val frontend:PipelinePhase<ConfigurationPipelineArtifact,WebFrontendPipelineArtifact>
    val generated:PipelinePhase<WebFrontendPipelineArtifact,WebFrontendPipelineArtifact>
    fun prepare(files:List<FirFile>,clean:List<FirFile>)
    companion object {
        fun load(): Frontend = ServiceLoader.load(Frontend::class.java).single()
    }
}
