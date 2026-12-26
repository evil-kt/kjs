@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)
package dev.kjs.stdlib

import dev.kjs.backend.*
import org.jetbrains.kotlin.backend.common.IrElementTransformerVoidWithContext
import org.jetbrains.kotlin.backend.common.lower.createIrBuilder
import org.jetbrains.kotlin.cli.pipeline.PipelinePhase
import org.jetbrains.kotlin.cli.pipeline.web.*
import org.jetbrains.kotlin.cli.pipeline.web.js.JsIrLoweringPipelinePhase
import org.jetbrains.kotlin.config.phaseConfig
import org.jetbrains.kotlin.config.phaser.*
import org.jetbrains.kotlin.ir.backend.js.*
import org.jetbrains.kotlin.ir.builders.*
import org.jetbrains.kotlin.ir.declarations.IrFunction
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.expressions.impl.*
import org.jetbrains.kotlin.ir.types.impl.IrDynamicTypeImpl
import org.jetbrains.kotlin.ir.visitors.transformChildrenVoid
import org.jetbrains.kotlin.types.Variance

internal object StdlibLowering : PipelinePhase<WebLoadedIrPipelineArtifact, JsLoweredIrPipelineArtifact>("StdlibLowering") {
    override fun executePhase(input: WebLoadedIrPipelineArtifact): JsLoweredIrPipelineArtifact {
        // Ask the stock phase to prepare its context, linker and dependency
        // order. Defer the actual JS passes to our loop for this build only.
        val bridge = jsLowerings.single { it.name == "ReplaceExportedSuspendFunctionsCallsWithTheirBridgeCall" }
        val original = input.configuration.phaseConfig ?: PhaseConfig()
        val config = input.configuration.copy().apply { phaseConfig = PhaseConfig(disabled = PhaseSet.All) }
        val ir = checkNotNull(JsIrLoweringPipelinePhase.executePhase(input.copy(configuration = config)))
        // Keep lowerPreservingTags' stage numbers. The two suspend adapters
        // in DeepRecursive and iterator need stable cross-module signatures.
        val stage = ir.context.irFactory.stageController as WholeWorldStageController
        val state = PhaserState()
        for ((index, phase) in jsLowerings.withIndex()) {
            stage.currentStage = index + 1
            for (module in ir.allModules) {
                phase.invoke(original, state, ir.context, module)
                if (phase === bridge) module.files.forEach { lowerInvocations(ir.context, it) }
            }
        }
        stage.currentStage = jsLowerings.size + 1
        val calls = RuntimeCalls(ir.context)
        ir.allModules.forEach { it.transformChildrenVoid(calls) }
        return ir.copy(configuration = input.configuration)
    }
}

// Kotlin has now generated the suspend bridges. Use their resolved symbols
// for the extra JS-only arguments without altering any KLIB signature.
private class RuntimeCalls(val context: JsIrBackendContext) : IrElementTransformerVoidWithContext() {
    private val dynamic = IrDynamicTypeImpl(emptyList(), Variance.INVARIANT)

    override fun visitCall(expression: IrCall): IrExpression {
        super.visitCall(expression)
        val owner = currentFunction?.irElement as? IrFunction
        val action = expression.coroutineCall(context, owner) ?: return expression
        val start = expression.startOffset
        val end = expression.endOffset
        val builder = context.createIrBuilder(currentScope!!.scope.scopeOwnerSymbol, start, end)
        fun js(code: String) = builder.irCall(context.symbols.jsCode, dynamic).apply {
            arguments[0] = builder.irString(code)
        }
        return IrDynamicOperatorExpressionImpl(start, end, expression.type, IrDynamicOperator.INVOKE).apply {
            if (action == CoroutineCall.TAG_REFERENCE) {
                receiver = js("Object.defineProperty")
                arguments.add(expression)
                arguments.add(js("Symbol.for('$TAG')"))
                arguments.add(js("({value:true})"))
            } else {
                val slot = if (action == CoroutineCall.LAMBDA_UNIT) LAMBDA_UNIT_SLOT else UNIT_SLOT
                check(expression.arguments.size == slot)
                receiver = IrRawFunctionReferenceImpl(start, end, dynamic, expression.symbol)
                for (arg in expression.arguments) arguments.add(checkNotNull(arg))
                arguments.add(if (action == CoroutineCall.FORWARD_UNIT) js("arguments[$LAMBDA_UNIT_SLOT]") else builder.irBoolean(true))
            }
        }
    }
}
