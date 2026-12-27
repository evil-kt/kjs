@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)
package dev.kjs.backend

import org.jetbrains.kotlin.cli.pipeline.PipelinePhase
import org.jetbrains.kotlin.cli.pipeline.web.*
import org.jetbrains.kotlin.cli.pipeline.web.js.JsIrLoweringPipelinePhase
import org.jetbrains.kotlin.config.phaseConfig
import org.jetbrains.kotlin.config.phaser.*
import org.jetbrains.kotlin.config.KotlinCompilerVersion
import org.jetbrains.kotlin.ir.backend.js.*
import org.jetbrains.kotlin.ir.declarations.IrFile
import org.jetbrains.kotlin.ir.declarations.IrModuleFragment
import java.io.File

internal interface JsTransforms {
    fun prepare(context: JsIrBackendContext, files: Collection<IrFile>) {}
    fun beforeExports(context: JsIrBackendContext, file: IrFile) {}
    fun afterSuspendBridges(context: JsIrBackendContext, file: IrFile) {}
    fun beforeJs(context: JsIrBackendContext, file: IrFile) {}
}

// Keep the compiler's original phases, state and stage IDs. Insertions run
// outside the phase list, so one session cannot change another's ordering.
internal class JsPipeline(private val transforms: JsTransforms, private val mode: String) :
    PipelinePhase<WebLoadedIrPipelineArtifact, JsLoweredIrPipelineArtifact>("KjsJsLowering") {
    private val phases = jsLowerings.toList()
    private val trace = System.getenv("KJS_BACKEND_TRACE")?.let(::File)
    private fun anchor(name: String) = phases.singleOrNull { it.name==name }
        ?: error("Kotlin ${KotlinCompilerVersion.VERSION}: expected exactly one JS lowering $name")
    private val exports = anchor("ImplicitlyExportedDeclarationsMarkingLowering")
    private val bridge = anchor("ReplaceExportedSuspendFunctionsCallsWithTheirBridgeCall")
    private val continuation = anchor("AddContinuationToNonLocalSuspendFunctionsLowering")

    init {
        // 2.4 marks implicit exports after generating suspend bridges.
        // In both versions the entry filter runs before either phase.
        val order = if (KotlinCompilerVersion.VERSION=="2.4.21") listOf(bridge,exports,continuation)
            else listOf(exports,bridge,continuation)
        check(order.zipWithNext().all { (a,b) -> phases.indexOf(a)<phases.indexOf(b) }) {
            "Kotlin ${KotlinCompilerVersion.VERSION}: expected " + order.joinToString(" before ") { it.name }
        }
    }

    override fun executePhase(input: WebLoadedIrPipelineArtifact): JsLoweredIrPipelineArtifact {
        // Let Kotlin build its linker, dependency order and context first.
        // Only this local configuration defers JS passes to lower().
        val prepare = input.configuration.copy().apply { phaseConfig = PhaseConfig(disabled = PhaseSet.All) }
        val ir = checkNotNull(JsIrLoweringPipelinePhase.executePhase(input.copy(configuration = prepare)))
        lower(ir.context, ir.allModules, ir.allModules.flatMap { it.files }, input.configuration.phaseConfig ?: PhaseConfig())
        return ir.copy(configuration = input.configuration)
    }

    fun lower(context: JsIrBackendContext, modules: Collection<IrModuleFragment>,
              files: Collection<IrFile>, config: PhaseConfig = context.phaseConfig) {
        val stage = context.irFactory.stageController as WholeWorldStageController
        val state = PhaserState()
        fun visit(label: String, action: (JsIrBackendContext, IrFile) -> Unit) {
            for (file in files) action(context,file)
            trace?.appendText(files.joinToString("") { "$mode\t$label\t${it.fileEntry.name}\n" })
        }
        stage.currentStage = 0
        transforms.prepare(context, files)
        visit("beforeExports",transforms::beforeExports)
        for ((index,phase) in phases.withIndex()) {
            stage.currentStage = index+1
            for (module in modules) phase.invoke(config,state,context,module)
            if (phase===bridge) visit("afterSuspendBridges",transforms::afterSuspendBridges)
        }
        stage.currentStage = phases.size+1
        visit("beforeJs",transforms::beforeJs)
    }
}
