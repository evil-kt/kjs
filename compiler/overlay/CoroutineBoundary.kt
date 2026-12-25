package dev.kjs.backend

import java.io.File
import org.jetbrains.kotlin.backend.common.lower.createIrBuilder
import org.jetbrains.kotlin.backend.common.IrElementTransformerVoidWithContext
import org.jetbrains.kotlin.name.Name
import org.jetbrains.kotlin.ir.backend.js.JsIrBackendContext
import org.jetbrains.kotlin.ir.backend.js.utils.JsGenerationContext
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
import org.jetbrains.kotlin.js.backend.ast.*
import org.jetbrains.kotlin.types.Variance
import org.jetbrains.org.objectweb.asm.*
import org.jetbrains.org.objectweb.asm.Opcodes.*

// Only kjs-created suspend callables opt in to the continuation convention.
// Symbol.for keeps the tag stable across files, separately linked ESM and HMR.
// No inspection of Function.length, names, source text or AsyncFunction.
private const val TAG = "dev.kjs.suspend.v1"

// Both Kotlin backends implement JS exports with promisify(fn). Suspend
// lambdas also have a Kotlin entry, selected inside orPromise(c, fn).
// Append a private optional bit on JS calls only. KLIB signatures and
// Kotlin continuations are unchanged. Old callers omit the bit.
private const val UNIT_SLOT = 1
private const val LAMBDA_UNIT_SLOT = 2
private val legacyRuntime = java.lang.Boolean.getBoolean("kjs.legacySharedPromises")
private fun IrType.payload() = (this as? IrSimpleType)?.arguments?.lastOrNull()?.typeOrNull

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

private fun JsExpression.withFlag(slot: Int, flag: JsExpression): JsExpression {
    check(this is JsInvocation && arguments.size==slot) { "Unexpected Kotlin/JS coroutine helper call" }
    arguments.add(flag)
    return this
}

// Select the convention by IR symbol and non-nullable payload, not by
// the export name, the generated JS spelling, or the runtime return value.
@OptIn(UnsafeDuringIrConstructionAPI::class)
fun jsBoundary(js: JsExpression, call: IrCall, context: JsGenerationContext): JsExpression {
    val symbols = context.staticContext.backendContext.symbols
    val slot = when (call.symbol.owner.name.asString()) {
        "jsObjectData" -> {
            if (call.symbol.owner.fqNameWhenAvailable?.asString()!="dev.kjs.jsObjectData") return js
            val items = ((js as? JsInvocation)?.arguments?.singleOrNull() as? JsArrayLiteral)?.expressions ?: return js
            if (items.size%2!=0) return js
            val props = mutableListOf<JsPropertyInitializer>(
                JsPropertyInitializer.KeyValue(JsStringLiteral("__proto__"),JsNullLiteral()))
            for (i in items.indices step 2) {
                val key = items[i] as? JsStringLiteral ?: return js
                // A second __proto__ key is a syntax error, even when quoted.
                if (key.value=="__proto__") return js
                props.add(JsPropertyInitializer.KeyValue(key,items[i+1]))
            }
            return JsObjectLiteral(props)
        }
        "promisify" -> {
            if (call.symbol != symbols.promisifyFunctionSymbol) return js
            val owner = context.currentFunction ?: return js
            if (owner.symbol == symbols.orPromiseFunctionSymbol) {
                // Only the JS branch enters promisify. The Kotlin branch
                // returns the original generator without touching its value.
                return js.withFlag(UNIT_SLOT,JsArrayAccess(JsNameRef("arguments"),JsIntLiteral(LAMBDA_UNIT_SLOT)))
            }
            if (owner.returnType.payload()?.isUnit()!=true) return js
            UNIT_SLOT
        }
        "orPromise" -> {
            if (call.symbol != symbols.orPromiseFunctionSymbol ||
                call.arguments[1]?.type?.payload()?.isUnit()!=true) return js
            LAMBDA_UNIT_SLOT
        }
        "constructCallableReference" -> {
            if (call.symbol != symbols.constructCallableReferenceSymbol) return js
            val type = call.arguments.firstOrNull()?.type ?: return js
            if (!type.isSuspendFunction() && !type.isKSuspendFunction()) return js
            val tag = JsInvocation(JsNameRef("for",JsNameRef("Symbol")),JsStringLiteral(TAG))
            val descriptor = JsObjectLiteral(listOf(
                JsPropertyInitializer.KeyValue(JsStringLiteral("value"),JsBooleanLiteral(true))))
            return JsInvocation(JsNameRef("defineProperty",JsNameRef("Object")),js,tag,descriptor)
        }
        else -> return js
    }
    // The local stdlib fragment is discarded when using a shared runtime.
    // Only require the new calling convention for code that actually ships.
    if (legacyRuntime && context.currentFunction?.fileOrNull?.module !== symbols.promisifyFunctionSymbol.owner.fileOrNull?.module)
        error("Suspend Unit exports require a shared stdlib with kjsStdlib.unitCompletion=1. Update or rebuild @evil-kt/stdlib.")
    return js.withFlag(slot,JsBooleanLiteral(true))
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

private val linkedModule = System.getProperty("kjs.linkModule")
private val moduleExport = org.jetbrains.kotlin.name.FqName("dev.kjs.JsModuleExport")

// Automatic exports belong to a package entry, not to every downstream
// application linking that package's KLIB. Keep explicit Kotlin annotations
// and compiler-provided exports on their normal path.
@OptIn(UnsafeDuringIrConstructionAPI::class)
fun ownExport(exported: Boolean, target: IrAnnotationContainer): Boolean {
    if (!exported || linkedModule==null || target !is IrDeclaration || !target.hasAnnotation(moduleExport))
        return exported
    return target.fileOrNull?.module?.name?.asString()?.removeSurrounding("<",">")==linkedModule
}

// Load version-checked overrides on the private linker class path. No
// compiler JAR, frontend plugin, KLIB or installed JS runtime is rewritten.
private const val IR = "org/jetbrains/kotlin/ir/"
private const val JS = IR+"backend/js/"
private const val HOOKS = "dev/kjs/backend/CoroutineBoundaryKt"

fun main(args: Array<String>) {
    val out = File(args.single())
    val lowering = JS+"lower/coroutines/ReplaceExportedSuspendFunctionsCallsWithTheirBridgeCall"
    val ctx = "L${JS}JsIrBackendContext;"
    val base = "org/jetbrains/kotlin/backend/common/BodyLoweringPass"
    val file = "L${IR}declarations/IrFile;"
    fun patch(owner: String, method: String, signature: String, hook: (MethodVisitor) -> MethodVisitor) {
        val path = "$owner.class"
        val bytes = checkNotNull(object {}.javaClass.classLoader.getResourceAsStream(path)).use { it.readBytes() }
        val reader = ClassReader(bytes)
        val writer = ClassWriter(reader,ClassWriter.COMPUTE_MAXS)
        var count = 0
        reader.accept(object : ClassVisitor(ASM9,writer) {
            var hasContext = false
            override fun visit(version: Int, access: Int, name: String, signature: String?, superName: String?,
                               interfaces: Array<out String>?) {
                if (owner==lowering) check(interfaces?.contains(base)==true) { "Unexpected JS lowering $owner" }
                super.visit(version,access,name,signature,superName,interfaces)
            }
            override fun visitField(access: Int, name: String, desc: String, signature: String?, value: Any?): FieldVisitor {
                if (name=="context" && desc==ctx) hasContext = true
                return super.visitField(access,name,desc,signature,value)
            }

            override fun visitEnd() {
                if (owner == lowering) {
                    // Complete the existing pass before appending any new
                    // file declarations. In IC this runs only on dirty IR.
                    check(hasContext) { "Unsupported coroutine lowering in $owner" }
                    super.visitMethod(ACC_PUBLIC,"lower","($file)V",null,null).apply {
                        visitCode()
                        visitVarInsn(ALOAD,0)
                        visitVarInsn(ALOAD,1)
                        visitMethodInsn(INVOKESPECIAL,base,"lower","($file)V",true)
                        visitVarInsn(ALOAD,0)
                        visitFieldInsn(GETFIELD,owner,"context",ctx)
                        visitVarInsn(ALOAD,1)
                        visitMethodInsn(INVOKESTATIC,HOOKS,"lowerInvocations","($ctx$file)V",false)
                        visitInsn(RETURN)
                        visitMaxs(0,0)
                        visitEnd()
                    }
                }
                super.visitEnd()
            }

            override fun visitMethod(access: Int, name: String, desc: String, signatureType: String?,
                                     exceptions: Array<out String>?): MethodVisitor {
                val next = super.visitMethod(access,name,desc,signatureType,exceptions)
                check(owner!=lowering || name!="lower" || desc!="($file)V") { "Kotlin now owns file lowering" }
                if (name!=method || desc!=signature) return next
                count++
                return hook(next)
            }
        },0)
        check(count==1) { "Unsupported Kotlin/JS backend $owner.$method" }
        File(out,path).apply { parentFile.mkdirs(); writeBytes(writer.toByteArray()) }
    }
    val body = "L${IR}expressions/IrBody;L${IR}declarations/IrDeclaration;"
    patch(lowering,"lower","($body)V") { it }
    val annotated = "L${IR}declarations/IrAnnotationContainer;"
    patch(JS+"utils/AnnotationUtilsKt","isJsExport","($annotated)Z") { next ->
        object : MethodVisitor(ASM9,next) {
            override fun visitInsn(op: Int) {
                if (op==IRETURN) {
                    visitVarInsn(ALOAD,0)
                    visitMethodInsn(INVOKESTATIC,HOOKS,"ownExport","(Z$annotated)Z",false)
                }
                super.visitInsn(op)
            }
        }
    }
    val result = "Lorg/jetbrains/kotlin/js/backend/ast/JsExpression;"
    val call = "L${IR}expressions/IrCall;L${JS}utils/JsGenerationContext;"
    patch(JS+"transformers/irToJs/IrElementToJsExpressionTransformer","visitCall","($call)$result") { next ->
        object : MethodVisitor(ASM9,next) {
            override fun visitInsn(op: Int) {
                if (op==ARETURN) {
                    visitVarInsn(ALOAD,1)
                    visitVarInsn(ALOAD,2)
                    visitMethodInsn(INVOKESTATIC,HOOKS,"jsBoundary","($result$call)$result",false)
                }
                super.visitInsn(op)
            }
        }
    }
}
