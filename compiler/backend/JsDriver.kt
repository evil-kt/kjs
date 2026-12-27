@file:OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class,
    org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)
package dev.kjs.backend

import org.jetbrains.kotlin.cli.pipeline.*
import org.jetbrains.kotlin.cli.pipeline.web.js.*
import org.jetbrains.kotlin.ir.backend.js.*
import org.jetbrains.kotlin.ir.backend.js.ic.IrCompilerICInterface
import org.jetbrains.kotlin.ir.backend.js.lower.*
import org.jetbrains.kotlin.ir.backend.js.transformers.irToJs.*
import org.jetbrains.kotlin.ir.declarations.IrModuleFragment
import org.jetbrains.kotlin.js.config.*

internal val writeOutputs get() = JsWriteOutputsPipelinePhase

// Match JsIrCompilerWithIC's preparation and fragment lifecycle. The runner
// retains the context, while each invocation gets fresh lowering state.
class JsDriver : Backend {
    private val application = Application()

    override fun compiler(module: IrModuleFragment, context: JsIrBackendContext,
                          granularity: JsGenerationGranularity, mode: String) =
        IrCompilerICInterface<JsIrProgramFragments> { modules, dirty ->
            for (input in modules) {
                if (context.configuration.getBoolean(JSConfigurationKeys.GENERATE_POLYFILLS))
                    collectNativeImplementations(context,input)
                moveBodilessDeclarationsToSeparatePlace(context,input)
            }
            generateJsTests(context,module)
            JsPipeline(application,mode).lower(context, modules, dirty)
            IrModuleToJsTransformer(context).makeIrFragmentsGenerators(dirty, modules, granularity)
        }
}
