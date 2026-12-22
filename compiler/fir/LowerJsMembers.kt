@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)

package dev.kjs.query

import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.expressions.impl.*
import org.jetbrains.kotlin.ir.types.*
import org.jetbrains.kotlin.ir.types.impl.*
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.ir.visitors.*
import org.jetbrains.kotlin.types.Variance

// Synthetic members exist in the receiver scope only. Lower their calls
// before KLIB serialization so no getter/setter symbol can escape.
internal class LowerJsMembers : IrGenerationExtension {
    override fun generate(moduleFragment: IrModuleFragment, pluginContext: IrPluginContext) {
        val dynamic = IrDynamicTypeImpl(emptyList(), Variance.INVARIANT)
        moduleFragment.transformChildrenVoid(object : IrElementTransformerVoid() {
            override fun visitCall(expression: IrCall): IrExpression {
                super.visitCall(expression)
                val fn = expression.symbol.owner
                val owner = fn.parent as? IrClass ?: return expression
                if (owner.fqNameWhenAvailable?.asString() != "dev.kjs.jsinfer") return expression
                val property = fn.correspondingPropertySymbol?.owner
                val name = (property?.name ?: fn.name).asString()
                val start = expression.startOffset
                val end = expression.endOffset
                val get = property?.getter == fn
                if (fn.isOperator && name == "invoke") {
                    val args = expression.arguments.drop(1)
                    val packed = args.lastOrNull() as? IrVararg
                    val callee = checkNotNull(expression.arguments.first())
                    val spread = packed?.elements?.any { it is IrSpreadElement } == true
                    return IrDynamicOperatorExpressionImpl(start, end, expression.type, IrDynamicOperator.INVOKE).apply {
                        if (spread && packed != null) {
                            receiver = IrDynamicMemberExpressionImpl(start,end,dynamic,"apply",callee)
                            arguments.add(IrConstImpl.constNull(start,end,pluginContext.irBuiltIns.anyNType))
                            val array = IrVarargImpl(start,end,pluginContext.irBuiltIns.arrayClass.typeWith(dynamic),dynamic)
                            for (arg in args.dropLast(1)) array.elements.add(checkNotNull(arg))
                            array.elements.addAll(packed.elements)
                            arguments.add(array)
                        } else {
                            receiver = callee
                            for (arg in args) when (arg) {
                                is IrVararg -> arg.elements.forEach { arguments.add(it as IrExpression) }
                                null -> Unit // omitted vararg
                                else -> arguments.add(arg)
                            }
                        }
                    }
                }
                if (fn.isOperator && (name == "get" || name == "set")) {
                    val read = name == "get"
                    val slot = IrDynamicOperatorExpressionImpl(start, end, if (read) expression.type else dynamic,
                        IrDynamicOperator.ARRAY_ACCESS).apply {
                        receiver = checkNotNull(expression.arguments[0])
                        arguments.add(checkNotNull(expression.arguments[1]))
                    }
                    if (read) return slot
                    return IrDynamicOperatorExpressionImpl(start, end, expression.type, IrDynamicOperator.EQ).apply {
                        receiver = slot
                        arguments.add(checkNotNull(expression.arguments[2]))
                    }
                }
                val access = IrDynamicMemberExpressionImpl(start, end, if (get) expression.type else dynamic,
                    name, checkNotNull(expression.arguments.first()))
                if (get) return access
                return IrDynamicOperatorExpressionImpl(start, end, expression.type,
                    if (property == null) IrDynamicOperator.INVOKE else IrDynamicOperator.EQ).apply {
                    receiver = access
                    for (arg in expression.arguments.drop(1)) {
                        if (arg is IrVararg) arg.elements.forEach { arguments.add(it as IrExpression) }
                        else arguments.add(checkNotNull(arg))
                    }
                }
            }
        })
    }
}
