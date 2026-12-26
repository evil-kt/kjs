@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)
package dev.kjs.stdlib

import dev.kjs.backend.*
import org.jetbrains.kotlin.backend.common.IrElementTransformerVoidWithContext
import org.jetbrains.kotlin.backend.common.lower.createIrBuilder
import org.jetbrains.kotlin.ir.backend.js.*
import org.jetbrains.kotlin.ir.builders.*
import org.jetbrains.kotlin.ir.declarations.IrFunction
import org.jetbrains.kotlin.ir.declarations.IrFile
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.expressions.impl.*
import org.jetbrains.kotlin.ir.types.impl.IrDynamicTypeImpl
import org.jetbrains.kotlin.ir.visitors.transformChildrenVoid
import org.jetbrains.kotlin.types.Variance

internal object StdlibLowering : JsTransforms {
    override fun afterSuspendBridges(context: JsIrBackendContext, file: IrFile) = lowerInvocations(context,file)
    override fun beforeJs(context: JsIrBackendContext, file: IrFile) = file.transformChildrenVoid(RuntimeCalls(context))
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
