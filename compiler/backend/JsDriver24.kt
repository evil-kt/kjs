package dev.kjs.backend

import org.jetbrains.kotlin.cli.pipeline.PipelinePhase
import org.jetbrains.kotlin.cli.pipeline.web.JsBackendPipelineArtifact

// In 2.4.21 the CLI writes outputs inside its backend phase. Kotlin
// 2.5.0 exposes the same operation as a separate pipeline phase.
internal val writeOutputs = object : PipelinePhase<JsBackendPipelineArtifact, JsBackendPipelineArtifact>("WriteJs") {
    override fun executePhase(input: JsBackendPipelineArtifact): JsBackendPipelineArtifact {
        input.result.values.forEach { it.writeAll() }
        return input
    }
}
