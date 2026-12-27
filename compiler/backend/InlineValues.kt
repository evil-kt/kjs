@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)
package dev.kjs.backend

import org.jetbrains.kotlin.backend.common.IrElementTransformerVoidWithContext
import org.jetbrains.kotlin.backend.common.lower.createIrBuilder
import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.descriptors.Modality
import org.jetbrains.kotlin.ir.IrStatement
import org.jetbrains.kotlin.ir.backend.js.JsIrBackendContext
import org.jetbrains.kotlin.ir.builders.*
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.symbols.*
import org.jetbrains.kotlin.ir.types.IrType
import org.jetbrains.kotlin.ir.types.classOrNull
import org.jetbrains.kotlin.ir.types.starProjectedType
import org.jetbrains.kotlin.ir.types.isNullable
import org.jetbrains.kotlin.ir.types.IrSimpleType
import org.jetbrains.kotlin.ir.types.typeOrNull
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.name.FqName

private val marker = FqName("dev.kjs.KjsInline")
private val jsExport = FqName("kotlin.js.JsExport")
private val nativeType = FqName("dev.kjs.JsType")
private val jsSignature = FqName("dev.kjs.JsSignature")
private fun IrClass.marked() = hasAnnotation(marker)
private fun IrFile.location(offset: Int): String {
    val line = if (offset >= 0) fileEntry.getLineNumber(offset) + 1 else 0
    val column = if (offset >= 0) fileEntry.getColumnNumber(offset) + 1 else 0
    return "${module.name} ${fileEntry.name}:$line:$column"
}
private fun reject(fn: IrFunction, detail: String): Nothing =
    error("${fn.file.location(fn.startOffset)}: @KjsInline ${fn.parentAsClass.fqNameWhenAvailable}.${fn.name}: $detail")

// Interpret only forwarding expressions. All operands of the original call
// are evaluated before substituting the expression, including unused delegate
// parameters. No compiler symbols or executable JS come from annotation text.
private sealed interface Step {
    data class Argument(val index: Int) : Step
    data class External(val target: IrSimpleFunctionSymbol, val inputs: List<Step>) : Step
}

private fun IrFunction.onlyExpression(): IrExpression {
    val body = body
    val result = when (body) {
        is IrExpressionBody -> body.expression
        is IrBlockBody -> body.statements.singleOrNull()
        else -> null
    }
    return (if (result is IrReturn) result.value else result) as? IrExpression
        ?: reject(this, "expected a single forwarding expression")
}

private fun recipe(fn: IrFunction, value: IrExpression, inputs: List<Step>, depth: Int = 0): Step {
    if (depth > 12) reject(fn, "recursive forwarding")
    fun sub(expr: IrExpression) = recipe(fn, expr, inputs, depth + 1)
    return when (value) {
        is IrGetValue -> inputs.getOrNull(fn.parameters.indexOfFirst { it.symbol == value.symbol })
            ?: reject(fn, "captured value")
        is IrGetField -> {
            val field = value.symbol.owner
            if (!field.isFinal || field.isStatic || !field.parentAsClass.marked()) reject(fn, "unexpected storage")
            sub(checkNotNull(value.receiver))
        }
        is IrCall -> {
            val call = value.symbol.owner
            val args = value.arguments.map { sub(it ?: reject(fn, "default argument")) }
            val impl = call.resolveFakeOverride() ?: call
            when {
                impl.fqNameWhenAvailable?.asString() == "kotlin.js.unsafeCast" -> args.single()
                impl.parentClassOrNull?.marked() == true -> {
                    // A nested external access might have side effects. Inlining
                    // could reorder, duplicate or discard it in the next method.
                    if (args.any { it !is Step.Argument }) reject(fn, "expected direct forwarding arguments")
                    recipe(impl, impl.onlyExpression(), args, depth + 1)
                }
                impl.isExternal || impl.parentClassOrNull?.isExternal == true -> Step.External(value.symbol, args)
                else -> reject(fn, "unsupported call to ${impl.fqNameWhenAvailable}")
            }
        }
        else -> reject(fn, "unsupported ${value::class.simpleName}")
    }
}

private fun IrBuilderWithScope.emit(step: Step, params: List<IrVariable>, result: IrType): IrExpression =
    when (step) {
        is Step.Argument -> irImplicitCast(irGet(params[step.index]), result)
        is Step.External -> irCall(step.target, result).apply {
            for (i in typeArguments.indices) typeArguments[i] = context.irBuiltIns.anyNType
            for ((i, item) in step.inputs.withIndex()) arguments[i] = emit(item, params, context.irBuiltIns.anyNType)
        }
    }

private fun IrClass.checkLayout() {
    fun requireShape(ok: Boolean, detail: String) {
        check(ok) { "${file.location(startOffset)}: @KjsInline $fqNameWhenAvailable: $detail" }
    }
    requireShape(kind == ClassKind.CLASS && !isInner && modality in setOf(Modality.FINAL, Modality.ABSTRACT),
        "expected a final wrapper or abstract carrier")
    requireShape(!hasAnnotation(jsExport) && !file.hasAnnotation(jsExport),
        "a wrapper with a JavaScript class export cannot be erased")
    requireShape(declarations.none { it is IrClass }, "nested classes and companion objects are unsupported")
    val primary = primaryConstructor ?: error("${file.location(startOffset)}: @KjsInline $name requires a primary constructor")
    val input = primary.parameters.singleOrNull() ?: reject(primary, "expected a single carrier parameter")
    requireShape(!input.type.isNullable() && input.type.classOrNull?.owner?.isExternal == true,
        "the carrier must be a non-null external reference")
    val fields = declarations.flatMap { d ->
        when (d) {
            is IrProperty -> listOfNotNull(d.backingField)
            is IrField -> listOf(d)
            else -> emptyList()
        }
    }.filterNot { it.isStatic }.distinct()
    val boxedInit = (getAnnotation(marker)?.arguments?.firstOrNull() as? IrConst)?.value == true
    requireShape(!boxedInit || modality == Modality.ABSTRACT, "boxedInit is only valid on an abstract carrier")
    requireShape(boxedInit || declarations.none { it is IrAnonymousInitializer && !it.isStatic },
        "initializers cannot be erased")
    val base = superTypes.singleOrNull()?.classOrNull?.owner
    val delegate = (primary.body as? IrBlockBody)?.statements
        ?.filterIsInstance<IrDelegatingConstructorCall>()?.singleOrNull()
    if (base?.fqNameWhenAvailable?.asString() == "kotlin.Any") {
        val field = fields.singleOrNull()
        requireShape(field != null && field.isFinal &&
            (field.initializer?.expression as? IrGetValue)?.symbol == input.symbol, "expected a single immutable carrier field")
    } else {
        requireShape(fields.isEmpty() && base != null && base.marked() && base.modality == Modality.ABSTRACT &&
            delegate?.symbol?.owner == base.primaryConstructor &&
            (delegate?.arguments?.singleOrNull() as? IrGetValue)?.symbol == input.symbol,
            "a wrapper must forward its only argument directly to its annotated base")
    }
}

// One registry per linker, shared only by its own resident IC updates. Never
// extract recipes a second time from declarations already lowered by Kotlin.
internal class InlineValues {
    private val constructors = mutableMapOf<IrConstructorSymbol, Step>()
    private val methods = mutableMapOf<IrSimpleFunctionSymbol, Step>()
    private val erased = mutableSetOf<IrClassSymbol>()

    fun lower(context: JsIrBackendContext, files: Collection<IrFile>) {
        for (file in files) for (klass in file.declarations.filterIsInstance<IrClass>()) {
            if (!klass.marked()) continue
            klass.checkLayout()
            if (klass.modality == Modality.FINAL) {
                erased += klass.symbol
                for (ctor in klass.constructors) {
                    if (ctor.parameters.size != 1) reject(ctor, "expected a unary constructor")
                    val arg = Step.Argument(0)
                    constructors[ctor.symbol] = if (ctor.isPrimary) arg else {
                        val call = ctor.onlyExpression() as? IrDelegatingConstructorCall
                            ?: reject(ctor, "expected delegation")
                        if (call.symbol.owner != klass.primaryConstructor) reject(ctor, "must delegate to primary constructor")
                        recipe(ctor, checkNotNull(call.arguments.single()), listOf(arg))
                    }
                }
            }
            for (fn in klass.functions + klass.properties.flatMap { listOfNotNull(it.getter, it.setter).asSequence() }) {
                if (fn.dispatchReceiverParameter == null) continue
                val impl = fn.resolveFakeOverride() ?: fn
                if (impl.parentClassOrNull?.marked() != true) continue
                val params = fn.parameters.indices.map { Step.Argument(it) }
                val step = recipe(impl, impl.onlyExpression(), params)
                // Once a box is gone the base cannot dynamically dispatch to
                // an override. Both paths must describe the same operation.
                if (klass.modality == Modality.FINAL && !fn.isFakeOverride) {
                    for (symbol in fn.overriddenSymbols) {
                        val base = symbol.owner.resolveFakeOverride() ?: symbol.owner
                        if (base.parentClassOrNull?.marked() != true ||
                            step != recipe(base, base.onlyExpression(), params))
                            reject(fn, "override changes the carrier operation")
                    }
                }
                methods[fn.symbol] = step
            }
        }
        if (erased.isEmpty() && methods.isEmpty()) return
        val rewrite = Rewrite(context)
        for (file in files) {
            // Enter the file scope as well as its declarations so diagnostics can locate the caller.
            file.transform(rewrite, null)
            file.declarations.removeAll { it is IrClass && it.symbol in erased }
        }
    }

    private inner class Rewrite(val backend: JsIrBackendContext) : IrElementTransformerVoidWithContext() {
        override fun visitClassNew(declaration: IrClass): IrStatement {
            if (!declaration.marked()) return super.visitClassNew(declaration)
            check(declaration.parent is IrFile) { "@KjsInline requires a top-level class" }
            return declaration
        }

        private fun builder(expr: IrExpression) =
            backend.createIrBuilder(currentScope!!.scope.scopeOwnerSymbol, expr.startOffset, expr.endOffset)

        override fun visitConstructorCall(expression: IrConstructorCall): IrExpression {
            super.visitConstructorCall(expression)
            val step = constructors[expression.symbol] ?: return expression
            val arg = expression.arguments.singleOrNull() ?: reject(expression.symbol.owner, "missing carrier")
            if (step is Step.Argument) return builder(expression).irImplicitCast(arg, expression.type)
            return builder(expression).irBlock(resultType = expression.type) {
                +emit(step, listOf(irTemporary(arg)), expression.type)
            }
        }

        // Stock KMP may have already compiled a second payload access.
        // In a binary body we cannot re-run FIR on the original expression.
        // Only guard the ambiguous case: the declared result wraps its own
        // input type a second time across an explicit external call contract.
        private fun checkNestedResult(call: IrCall) {
            val result = call.type as? IrSimpleType ?: return
            val carrier = result.classOrNull ?: return
            if (carrier !in erased || result.arguments.singleOrNull()?.typeOrNull?.classOrNull != carrier ||
                call.arguments.singleOrNull()?.type?.classOrNull != carrier) return
            val declaration = call.symbol.owner
            val signature = declaration.getAnnotation(jsSignature)?.arguments?.firstOrNull() as? IrConst
            if ((signature?.value as? String)?.trimStart()?.startsWith("typeof ") != true ||
                !carrier.owner.hasAnnotation(nativeType)) return
            error("${currentFile.location(call.startOffset)}: cannot verify nested @JsType " +
                "${carrier.owner.fqNameWhenAvailable} returned by ${declaration.fqNameWhenAvailable}. " +
                "Recompile the caller with kjs or pass the original reference.")
        }

        override fun visitCall(expression: IrCall): IrExpression {
            checkNestedResult(expression)
            super.visitCall(expression)
            val step = methods[expression.symbol] ?: return expression
            val fn = expression.symbol.owner
            val owner = fn.parentAsClass
            return builder(expression).irBlock(resultType = expression.type) {
                val args = expression.arguments.map { irTemporary(it ?: reject(fn, "default argument")) }
                val raw = emit(step, args, expression.type)
                // Unannotated descendants are still ordinary Kotlin objects.
                // Preserve their virtual dispatch when seen through the base.
                if (owner.modality == Modality.ABSTRACT) {
                    args.forEachIndexed { i, v -> expression.arguments[i] = irGet(v) }
                    val boxed = irIs(irGet(args.first()), owner.symbol.starProjectedType)
                    +irIfThenElse(expression.type, boxed, expression, raw)
                } else +raw
            }
        }

        override fun visitTypeOperator(expression: IrTypeOperatorCall): IrExpression {
            val target = expression.typeOperand.classOrNull
            if (target in erased && expression.operator in setOf(
                IrTypeOperator.INSTANCEOF, IrTypeOperator.NOT_INSTANCEOF, IrTypeOperator.CAST, IrTypeOperator.SAFE_CAST))
                error("${currentFile.location(expression.startOffset)}: @KjsInline does not support explicit runtime checks or casts to ${target?.owner?.fqNameWhenAvailable}")
            return super.visitTypeOperator(expression)
        }

        override fun visitRichCallableReference(expression: IrRichCallableReference<*>): IrExpression {
            val member = expression.reflectionTargetSymbol?.owner as? IrDeclaration
            if (member?.parentClassOrNull?.symbol in erased)
                error("${currentFile.location(expression.startOffset)}: @KjsInline does not support callable references to erased members of ${member?.parentClassOrNull?.fqNameWhenAvailable}")
            return super.visitRichCallableReference(expression)
        }

        override fun visitClassReference(expression: IrClassReference): IrExpression {
            if (expression.symbol in erased) error("${currentFile.location(expression.startOffset)}: @KjsInline does not support class references to ${(expression.symbol.owner as? IrClass)?.fqNameWhenAvailable}")
            return super.visitClassReference(expression)
        }
    }
}
