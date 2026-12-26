package dev.kjs.backend

import org.jetbrains.kotlin.backend.common.lower.createIrBuilder
import org.jetbrains.kotlin.backend.common.IrElementTransformerVoidWithContext
import org.jetbrains.kotlin.name.Name
import org.jetbrains.kotlin.ir.backend.js.JsIrBackendContext
import org.jetbrains.kotlin.ir.builders.*
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.builders.declarations.buildFun
import org.jetbrains.kotlin.ir.builders.declarations.addValueParameter
import org.jetbrains.kotlin.ir.expressions.impl.IrRichFunctionReferenceImpl
import org.jetbrains.kotlin.ir.expressions.impl.IrVarargImpl
import org.jetbrains.kotlin.descriptors.DescriptorVisibilities
import org.jetbrains.kotlin.name.SpecialNames
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.expressions.impl.IrDynamicOperatorExpressionImpl
import org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI
import org.jetbrains.kotlin.ir.types.*
import org.jetbrains.kotlin.ir.types.impl.IrDynamicTypeImpl
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.ir.visitors.IrElementTransformerVoid
import org.jetbrains.kotlin.ir.visitors.transformChildrenVoid
import org.jetbrains.kotlin.types.Variance


// Only kjs-created suspend callables opt in to the continuation convention.
// Symbol.for keeps the tag stable across files, separately linked ESM and HMR.
// No inspection of Function.length, names, source text or AsyncFunction.
internal const val TAG = "dev.kjs.suspend.v1"

// Both Kotlin backends implement JS exports with promisify(fn). Suspend
// lambdas also have a Kotlin entry, selected inside orPromise(c, fn).
// Append a private optional bit on JS calls only. KLIB signatures and
// Kotlin continuations are unchanged. Old callers omit the bit.
internal const val UNIT_SLOT = 1
internal const val LAMBDA_UNIT_SLOT = 2
private fun IrType.payload() = (this as? IrSimpleType)?.arguments?.lastOrNull()?.typeOrNull

internal enum class CoroutineCall { PROMISE_UNIT, LAMBDA_UNIT, FORWARD_UNIT, TAG_REFERENCE }

// Both the runtime producer and the application linker must select the
// convention from the same symbols, before JS names or arities are lost.
@OptIn(UnsafeDuringIrConstructionAPI::class)
internal fun IrCall.coroutineCall(context: JsIrBackendContext, owner: IrFunction?): CoroutineCall? {
    val symbols = context.symbols
    return when (symbol.owner.name.asString()) {
        "promisify" -> when {
            symbol != symbols.promisifyFunctionSymbol || owner == null -> null
            owner.symbol == symbols.orPromiseFunctionSymbol -> CoroutineCall.FORWARD_UNIT
            owner.returnType.payload()?.isUnit() == true -> CoroutineCall.PROMISE_UNIT
            else -> null
        }
        "orPromise" -> if (symbol == symbols.orPromiseFunctionSymbol &&
            arguments[1]?.type?.payload()?.isUnit() == true) CoroutineCall.LAMBDA_UNIT else null
        "constructCallableReference" -> {
            if (symbol != symbols.constructCallableReferenceSymbol) return null
            val type = arguments.firstOrNull()?.type ?: return null
            if (type.isSuspendFunction() || type.isKSuspendFunction()) CoroutineCall.TAG_REFERENCE else null
        }
        else -> null
    }
}

// By this point Kotlin has inlined Result.onSuccess(resolve) into the
// completion's resumeWith. Capture the bit in the original Promise executor
// and select its single resolve argument there, even after a real suspension.
// Never identify Unit by testing the value: T or Any may hold the same object.
@OptIn(UnsafeDuringIrConstructionAPI::class)
private fun lowerPromiseCompletion(context: JsIrBackendContext, fn: IrSimpleFunction) {
    val body = fn.body as? IrBlockBody ?: return // a declaration-only dependency
    check(fn.parameters.size == UNIT_SLOT) { "Unexpected Kotlin/JS promisify signature" }
    val builder = context.createIrBuilder(fn.symbol,fn.startOffset,fn.endOffset)
    fn.body = builder.irBlockBody {
        val asVoid = irTemporary(irCall(context.symbols.jsCode,context.irBuiltIns.booleanType).apply {
            arguments[0] = irString("arguments[$UNIT_SLOT] === true")
        },"unitResult")
        var matches = 0
        body.transformChildrenVoid(object : IrElementTransformerVoid() {
            override fun visitInlinedFunctionBlock(block: IrInlinedFunctionBlock): IrExpression {
                val name = block.inlinedFunctionSymbol?.owner?.fqNameWhenAvailable?.asString()
                if (name != "kotlin.onSuccess") return super.visitInlinedFunctionBlock(block)
                block.transformChildrenVoid(object : IrElementTransformerVoid() {
                    override fun visitCall(expression: IrCall): IrExpression {
                        if (expression.symbol.owner.name.asString()=="invoke" && expression.arguments.size==2) {
                            val value = checkNotNull(expression.arguments[1])
                            val undefined = irCall(context.symbols.jsCode,value.type).apply {
                                arguments[0] = irString("void 0")
                            }
                            expression.arguments[1] = irIfThenElse(value.type,irGet(asVoid),undefined,value)
                            matches++
                        }
                        return super.visitCall(expression)
                    }
                })
                return block
            }
        })
        check(matches==1) { "Expected one Kotlin/JS promisify success resolver, found $matches" }
        for (statement in body.statements) +statement
    }
}

// Split invoke *before* K2 adds its continuation and builds either a state
// machine or a generator. Values in variables, fields and generics all use
// the same convention. This runs for calls deserialized from a KLIB too.
@OptIn(UnsafeDuringIrConstructionAPI::class)
fun lowerInvocations(context: JsIrBackendContext, file: IrFile) {
    if (file.packageFqName.asString()=="kotlin.coroutines.intrinsics") {
        val symbol = context.symbols.promisifyFunctionSymbol
        file.declarations.filterIsInstance<IrSimpleFunction>().singleOrNull { it.symbol==symbol }
            ?.let { lowerPromiseCompletion(context,it) }
    }
    val adapter = lazy(LazyThreadSafetyMode.NONE) { callbackBridge(context,file) }
    file.transformChildrenVoid(object : IrElementTransformerVoidWithContext() {
        override fun visitCall(expression: IrCall): IrExpression {
            super.visitCall(expression)
            if (!expression.symbol.isBound) return expression
            val method = expression.symbol.owner
            val name = method.name.asString()
            val direct = method.isSuspend && name=="invoke" &&
                method.dispatchReceiverParameter?.type?.isSuspendFunction()==true
            if (!direct) {
                if (name !in starters || method.fqNameWhenAvailable?.parent()?.asString() !in coroutinePackages ||
                    file.packageFqName.asString() in coroutinePackages) return expression
                val type = expression.arguments.firstOrNull()?.type ?: return expression
                if (!type.isSuspendFunction() && !type.isKSuspendFunction()) return expression
            }
            val start = expression.startOffset
            val end = expression.endOffset
            val type = expression.type
            val owner = currentScope?.irElement as? IrDeclaration ?: return expression
            val builder = context.createIrBuilder(owner.symbol,start,end)
            return builder.irBlock(resultType=type) {
                // Evaluate the callback only once, even if it came from a getter.
                val callback = irTemporary(checkNotNull(expression.arguments[0]))
                val native = IrDynamicOperatorExpressionImpl(start,end,context.irBuiltIns.booleanType,
                    IrDynamicOperator.ARRAY_ACCESS).apply {
                    receiver = irGet(callback)
                    arguments.add(irCall(context.symbols.jsCode).apply { arguments[0]=irString("Symbol.for('$TAG')") })
                }
                expression.arguments[0] = irGet(callback)
                if (direct) {
                    val args = expression.arguments.drop(1).map { irTemporary(checkNotNull(it)) }
                    for ((i,arg) in args.withIndex()) expression.arguments[i+1] = irGet(arg)
                    val fromJs = jsAwait(context,adapter.value,callback,args,type,start,end)
                    +irIfThenElse(type,native,expression,fromJs)
                } else {
                    val wrapper = wrapForStart(context,adapter.value,owner,callback,start,end)
                    expression.arguments[0] = irIfThenElse(wrapper.type,native,irGet(callback),wrapper)
                    +expression
                }
            }
        }
    })
    if (adapter.isInitialized()) file.declarations.add(adapter.value)
}

// startCoroutine and createCoroutine bypass invoke. They require a real
// Kotlin coroutine and the latter must stay lazy until resume(). Leave
// internal stdlib handoffs (including promisify's generator) untouched.
private val coroutinePackages = setOf("kotlin.coroutines","kotlin.coroutines.intrinsics")
private val starters = setOf("createCoroutine","startCoroutine","createCoroutineUnintercepted","startCoroutineUninterceptedOrReturn",
    "createCoroutineUninterceptedGeneratorVersion","startCoroutineUninterceptedOrReturnGeneratorVersion",
    "createCoroutineUninterceptedNonGeneratorVersion","startCoroutineUninterceptedOrReturnNonGeneratorVersion")

@OptIn(UnsafeDuringIrConstructionAPI::class)
private fun wrapForStart(ctx: JsIrBackendContext, adapter: IrSimpleFunction, owner: IrDeclaration, callback: IrVariable,
                         start: Int, end: Int): IrExpression {
    val signature = (callback.type as IrSimpleType).arguments.map { it.typeOrNull ?: ctx.irBuiltIns.anyNType }
    val payload = signature.last()
    val lambda = ctx.irFactory.buildFun {
        name = SpecialNames.ANONYMOUS
        returnType = payload
        visibility = DescriptorVisibilities.LOCAL
        origin = IrDeclarationOrigin.LOCAL_FUNCTION_FOR_LAMBDA
        isSuspend = true
        startOffset = start
        endOffset = end
    }
    lambda.parent = owner as? IrDeclarationParent ?: owner.parent
    val params = signature.dropLast(1).mapIndexed { i,t -> lambda.addValueParameter("p$i",t) }
    lambda.body = ctx.createIrBuilder(lambda.symbol,start,end).irBlockBody {
        +irReturn(jsAwait(ctx,adapter,callback,params,payload,start,end))
    }
    val function = ctx.irBuiltIns.suspendFunctionN(signature.size-1)
    val invoke = function.functions.single { it.name.asString()=="invoke" }
    return IrRichFunctionReferenceImpl(start,end,function.symbol.typeWith(signature),
        null,invoke.symbol,lambda,IrStatementOrigin.LAMBDA)
}

// The pinned Kotlin/JS await intrinsic calls then(resolve, reject) directly.
// Adopting here avoids an extra tick and handles foreign promises as well.
// GeneratorCoroutineImpl uses null to mean "no exception". Wrap nullish
// failures before resumption, preserving the exact original reason.
private const val CALLBACK = """(function(fn, args) {
    return {then: function(ok, reject) {
        function fail(reason) {
            if (reason == null) {
                var error = new Error("A suspend callback failed without an Error")
                error.reason = reason
                reject(error)
            } else reject(reason)
        }
        try { Promise.resolve(Reflect.apply(fn, void 0, args)).then(ok, fail) }
        catch (error) { fail(error) }
    }}
})"""

private fun callbackBridge(ctx: JsIrBackendContext, file: IrFile): IrSimpleFunction {
    val dynamic = IrDynamicTypeImpl(emptyList(),Variance.INVARIANT)
    val adapter = ctx.irFactory.buildFun {
        name = Name.identifier("kjsInvokeSuspendCallback")
        returnType = dynamic
        visibility = DescriptorVisibilities.PRIVATE
        origin = IrDeclarationOrigin.DEFINED
    }.apply { parent = file }
    val fn = adapter.addValueParameter("fn",dynamic)
    val args = adapter.addValueParameter("args",dynamic)
    adapter.body = ctx.createIrBuilder(adapter.symbol).irBlockBody {
        val code = irCall(ctx.symbols.jsCode).apply { arguments[0]=irString(CALLBACK) }
        +irReturn(IrDynamicOperatorExpressionImpl(startOffset,endOffset,dynamic,IrDynamicOperator.INVOKE).apply {
            receiver = code
            arguments.add(irGet(fn))
            arguments.add(irGet(args))
        })
    }
    return adapter
}

private fun IrBuilderWithScope.jsAwait(ctx: JsIrBackendContext, adapter: IrSimpleFunction, callback: IrVariable,
                                       args: List<IrValueDeclaration>, type: IrType, start: Int, end: Int): IrExpression {
    val dynamic = IrDynamicTypeImpl(emptyList(),Variance.INVARIANT)
    val argumentsArray = IrVarargImpl(start,end,ctx.irBuiltIns.arrayClass.typeWith(dynamic),dynamic).apply {
        args.forEach { elements.add(irGet(it)) }
    }
    val awaited = irCall(ctx.symbols.awaitFunctionSymbol,type).apply {
        typeArguments[0] = type
        arguments[0] = irCall(adapter.symbol).apply {
            arguments[0] = irGet(callback)
            arguments[1] = argumentsArray
        }
    }
    // For suspend () -> Unit Kotlin must receive Unit even when a JS
    // callback resolves to undefined or some other ignored result.
    return if (!type.isUnit()) awaited else irBlock(resultType=type) {
        +awaited
        +irUnit()
    }
}
