@file:OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class,
    org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)
package dev.kjs.backend

import org.jetbrains.kotlin.backend.common.phaser.then
import org.jetbrains.kotlin.cli.common.arguments.K2JSCompilerArguments
import org.jetbrains.kotlin.cli.common.messages.MessageRenderer
import org.jetbrains.kotlin.cli.common.messages.PrintingMessageCollector
import org.jetbrains.kotlin.cli.js.K2JSCompiler
import org.jetbrains.kotlin.cli.pipeline.*
import org.jetbrains.kotlin.cli.pipeline.web.*
import org.jetbrains.kotlin.cli.pipeline.web.js.*
import org.jetbrains.kotlin.config.Services
import org.jetbrains.kotlin.ir.backend.js.*
import org.jetbrains.kotlin.ir.backend.js.ic.IrCompilerICInterface
import org.jetbrains.kotlin.ir.backend.js.lower.*
import org.jetbrains.kotlin.ir.backend.js.transformers.irToJs.*
import org.jetbrains.kotlin.ir.declarations.IrModuleFragment
import org.jetbrains.kotlin.js.config.*
import kotlin.system.exitProcess

private object Application : JsTransforms

// Match JsIrCompilerWithIC's preparation and fragment lifecycle. The runner
// retains the context, while each invocation gets fresh lowering state.
class JsDriver : Backend {
    override fun compiler(module: IrModuleFragment, context: JsIrBackendContext,
                          granularity: JsGenerationGranularity, mode: String) =
        IrCompilerICInterface<JsIrProgramFragments> { modules, dirty ->
            for (input in modules) {
                if (context.configuration.getBoolean(JSConfigurationKeys.GENERATE_POLYFILLS))
                    collectNativeImplementations(context,input)
                moveBodilessDeclarationsToSeparatePlace(context,input)
            }
            generateJsTests(context,module)
            JsPipeline(Application,mode).lower(context, modules, dirty)
            IrModuleToJsTransformer(context).makeIrFragmentsGenerators(dirty, modules, granularity)
        }
}

fun main(argv: Array<String>) {
    val compiler = K2JSCompiler()
    val args = compiler.createArguments()
    compiler.parseArguments(argv,args)
    val pipeline = object : AbstractCliPipeline<K2JSCompilerArguments>() {
        override val defaultPerformanceManager = compiler.defaultPerformanceManager
        override fun createCompoundPhase(arguments: K2JSCompilerArguments) =
            JsConfigurationPhase then JsIrLoadingPipelinePhase then JsPipeline(Application,"cold") then
                JsCodegenPipelinePhase then JsWriteOutputsPipelinePhase
    }
    val messages = PrintingMessageCollector(System.err,MessageRenderer.PLAIN_RELATIVE_PATHS,args.verbose)
    exitProcess(pipeline.execute(args,Services.EMPTY,messages).code)
}
