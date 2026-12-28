@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)

package dev.kjs.query

import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.backend.common.IrElementTransformerVoidWithContext
import org.jetbrains.kotlin.backend.common.lower.DeclarationIrBuilder
import org.jetbrains.kotlin.ir.IrElement
import org.jetbrains.kotlin.ir.builders.*
import org.jetbrains.kotlin.fir.declarations.FirDeclarationOrigin
import org.jetbrains.kotlin.fir.lazy.Fir2IrLazySimpleFunction
import org.jetbrains.kotlin.fir.unwrapFakeOverrides
import org.jetbrains.kotlin.name.CallableId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.expressions.impl.*
import org.jetbrains.kotlin.ir.types.*
import org.jetbrains.kotlin.ir.types.isNullable
import org.jetbrains.kotlin.ir.types.impl.*
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.ir.visitors.*
import org.jetbrains.kotlin.types.Variance

// Synthetic members exist in the receiver scope only. Lower their calls
// before KLIB serialization so no getter/setter symbol can escape.
internal class LowerJsMembers : IrGenerationExtension {
    override fun generate(moduleFragment: IrModuleFragment, pluginContext: IrPluginContext) {
        val dynamic = IrDynamicTypeImpl(emptyList(), Variance.INVARIANT)
        val literals = ObjectLiterals(pluginContext, dynamic)
        // The consumer can have the same adapter as an upstream KLIB. Always
        // select the active module's implementation, including during IC.
        val localFunctions by lazy {
            moduleFragment.files.flatMap { it.declarations.filterIsInstance<IrSimpleFunction>() }
                .groupBy { it.fqNameWhenAvailable?.asString() }
        }
        val localImports by lazy {
            moduleFragment.files.flatMap { it.declarations.filterIsInstance<IrProperty>() }
                .filter { it.isExternal }.associateBy { it.fqNameWhenAvailable?.asString() }
        }
        val registry by lazy { Inference.cli.projection }
        val dsl by lazy { Inference.cli.dslScopes }
        fun constructor(id: String): IrSimpleFunction {
            val name=checkNotNull(registry.named.constructor(id,null)
                ?: registry.plan.named[id]?.get(0)?.parts?.firstOrNull { it.kind=="valueImport" }?.text)
            val pkg=FqName(name).parent()
            val prop=CallableId(Inference.paths[pkg.asString()]?.let(::FqName) ?: pkg,
                    org.jetbrains.kotlin.name.Name.identifier("__kjs_"+registry.named.valueFor(id)))
            return localImports[prop.asSingleFqName().asString()]?.getter
                ?: pluginContext.referenceProperties(prop).singleOrNull()?.owner?.getter
                ?: error("Missing external constructor $name")
        }
        moduleFragment.transformChildrenVoid(object : IrElementTransformerVoidWithContext() {
            private fun adapter(name: String) = localFunctions[name]?.singleOrNull()?.symbol ?: FqName(name).let {
                pluginContext.referenceFunctions(CallableId(it.parent(),it.shortName())).singleOrNull()
                    ?: error("Missing or overloaded kjs binding adapter $name")
            }
            private fun lowerBinding(call: IrCall, binding: KotlinBinding): IrExpression {
                val target = adapter(checkNotNull(binding.target) { "Missing kjs plugin for "+binding.operation })
                val start = call.startOffset
                val end = call.endOffset
                val context = binding.context != null
                val offset = if (context) 2 else 1
                check(call.arguments.size == offset + binding.parameters.size)
                val writer = Inference.cli.writer(binding.operation)
                val result = dsl[org.jetbrains.kotlin.name.ClassId.topLevel(dslName(binding.result))]
                    ?.carrier?.asSingleFqName()?.asString() ?: binding.result
                val params = target.owner.parameters
                val base = offset + (if (binding.scoped) 2 else 1)
                val direct = params.drop(base).associateBy { it.name.asString() }
                check((params.size == base || binding.writes.isNotEmpty() &&
                    binding.writes.keys.all { it in direct } && direct.values.all { it.defaultValue!=null }) &&
                    params[0].type.classFqName == inferId.asSingleFqName() &&
                    (!context || params[1].type.classFqName?.asString() == binding.context) &&
                    params.subList(offset,base).all { it.type is IrDynamicType } &&
                    target.owner.returnType.classFqName?.asString() == result) {
                    "Invalid adapter ${binding.target} for ${binding.operation}"
                }
                val builder = DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,start,end)
                // FIR2IR has already ordered side effects for named arguments.
                // A missing optional argument has no slot value and must not
                // become a property with an explicit null/false value.
                return builder.irBlock(resultType=call.type) {
                    val receiver = irTemporary(checkNotNull(call.arguments[0]))
                    val props = irTemporary(irCall(adapter("dev.kjs.bindings.newProps")))
                    // An opted-in adapter may invoke a suspend callback inside
                    // its own Job. Calling through JS first would start it in
                    // EmptyCoroutineContext. Never infer this from JS arity.
                    val modes = if (binding.scoped) irTemporary(irCall(adapter("dev.kjs.bindings.newProps"))) else null
                    for ((i,param) in binding.parameters.withIndex()) {
                        val value = call.arguments[offset+i] ?: continue
                        val write = binding.writes[param.text]
                        if (write != null) {
                            if (writer!=null) {
                                // Give the existing framework transform the l-value itself.
                                // A property receiver with effects must be captured only once.
                                val exact = (value.type as? IrSimpleType)?.takeIf { !it.isNullable() && it.arguments.isEmpty() }
                                    ?.classFqName?.asString()
                                +irCall(adapter(binding.conversion(write,exact) ?: writer)).apply {
                                    typeArguments[0] = value.type
                                    arguments[0] = irGet(props)
                                    arguments[1] = irString(binding.keys[write[0].text] ?: write[0].text)
                                    arguments[2] = irString(binding.keys[write[1].text] ?: write[1].text)
                                    arguments[3] = value
                                }
                            }
                            continue
                        }
                        if (modes!=null && binding.callbacks[param.text]?.scope=="context") {
                            val suspended = suspendCallableName.matches(value.type.classFqName?.asString().orEmpty()) ||
                                (value as? IrFunctionExpression)?.function?.isSuspend==true
                            val mode = IrDynamicMemberExpressionImpl(start,end,dynamic,param.text,irGet(modes))
                            +IrDynamicOperatorExpressionImpl(start,end,pluginContext.irBuiltIns.unitType,IrDynamicOperator.EQ).apply {
                                this.receiver = mode
                                arguments.add(builder.irBoolean(suspended))
                            }
                        }
                        val key = binding.keys[param.text]
                        val member = if (key==null) IrDynamicMemberExpressionImpl(start,end,dynamic,param.text,irGet(props))
                            else IrDynamicOperatorExpressionImpl(start,end,dynamic,IrDynamicOperator.ARRAY_ACCESS).apply {
                                this.receiver = irGet(props)
                                arguments.add(builder.irString(key))
                            }
                        +IrDynamicOperatorExpressionImpl(start,end,pluginContext.irBuiltIns.unitType,IrDynamicOperator.EQ).apply {
                            this.receiver = member
                            arguments.add(value)
                        }
                    }
                    +irCall(target).apply {
                        arguments[0] = irGet(receiver)
                        if (context) arguments[1] = checkNotNull(call.arguments[1])
                        arguments[offset] = irGet(props)
                        if (modes!=null) arguments[offset+1] = irGet(modes)
                        // Keep writable expressions intact for the active adapter's
                        // compiler plugin. In particular, never wrap a getter in props.
                        val groups = binding.writes.values.map { it[0].text }.distinct()
                        // The adapter may opt in to a type parameter per value/change pair.
                        // Its binder can then check the actual target's setter type.
                        if (typeArguments.isNotEmpty()) {
                            require(typeArguments.size == groups.size)
                            for (index in groups.indices) typeArguments[index] = pluginContext.irBuiltIns.anyNType
                        }
                        for ((i,p) in binding.parameters.withIndex()) if (writer==null && p.text in binding.writes) {
                            val parameter = direct.getValue(p.text)
                            val targetValue = call.arguments[offset+i] ?: continue
                            if (typeArguments.isNotEmpty()) {
                                val group = binding.writes.getValue(p.text)[0].text
                                typeArguments[groups.indexOf(group)] = targetValue.type
                            }
                            arguments[parameter.indexInParameters] = targetValue
                        }
                    }
                }
            }
            override fun visitGetObjectValue(expression: IrGetObjectValue): IrExpression {
                val cls=expression.symbol.owner.classId
                val origin=dsl[cls]?.value
                if (origin!=null) {
                    val fqn=FqName(origin)
                    val property=CallableId(fqn.parent(),fqn.shortName())
                    val getter=localImports[origin]?.getter ?: pluginContext.referenceProperties(property)
                        .singleOrNull()?.owner?.getter ?: error("Missing DSL value $origin")
                    return DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,expression.startOffset,expression.endOffset)
                        .irCall(getter.symbol)
                }
                val id = cls?.editorRow() ?: return expression
                return DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,expression.startOffset,expression.endOffset)
                    .irCall(constructor(id).symbol)
            }
            private fun retained(block: IrExpression, marker: String): Boolean {
                if(marker.isEmpty()) return false
                val annotation=FqName(marker)
                var found=false
                block.acceptChildrenVoid(object : IrVisitorVoid() {
                    override fun visitElement(element: IrElement) {
                        if(!found) element.acceptChildrenVoid(this)
                    }
                    override fun visitCall(expression: IrCall) {
                        if (expression.symbol.owner.hasAnnotation(annotation)) found=true
                        else visitElement(expression)
                    }
                })
                return found
            }

            override fun visitTypeOperator(expression: IrTypeOperatorCall): IrExpression {
                super.visitTypeOperator(expression)
                // Collapse only direct SAM conversions on a virtual receiver.
                // An annotated child call may need the original SAM in a later IR plugin.
                if (expression.operator==IrTypeOperator.SAM_CONVERSION && expression.argument is IrFunctionExpression) {
                    val type=expression.typeOperand as? IrSimpleType ?: return expression
                    if (type.arguments.isEmpty()) {
                        val name=type.classFqName?.asString() ?: return expression
                        val shared=Inference.cli.samFactories[name] ?: return expression
                        val target=adapter(shared)
                        check(target.owner.returnType.classFqName==type.classFqName && target.owner.parameters.size==1)
                        return DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,expression.startOffset,expression.endOffset)
                            .irCall(target,expression.type).apply { arguments[0]=expression.argument }
                    }
                    val id=type.arguments.singleOrNull()?.typeOrNull?.classOrNull?.owner?.classId
                    val factory=dsl[id]?.spec?.get(0)?.parts?.singleOrNull()
                    if (factory?.kind=="sam" && factory.text==type.classFqName?.asString() &&
                        !retained(expression.argument, factory[1].text)) {
                        val target=adapter(factory[0].text)
                        check(target.owner.returnType.classFqName==type.classFqName && target.owner.parameters.size==1)
                        return DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,expression.startOffset,expression.endOffset)
                            .irCall(target,expression.type).apply { arguments[0]=expression.argument }
                    }
                }
                if (expression.operator != IrTypeOperator.INSTANCEOF && expression.operator != IrTypeOperator.NOT_INSTANCEOF) return expression
                val id=expression.typeOperand.classOrNull?.owner?.classId?.editorRow() ?: return expression
                val start = expression.startOffset
                val end = expression.endOffset
                val ctor = constructor(id)
                val builder = DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,start,end)
                return builder.irCall(adapter("dev.kjs.isJsInstance")).apply {
                    arguments[0] = expression.argument
                    arguments[1] = builder.irCall(ctor.symbol)
                    arguments[2] = builder.irBoolean(expression.operator == IrTypeOperator.NOT_INSTANCEOF)
                    arguments[3] = builder.irBoolean(expression.typeOperand.isNullable())
                }
            }

            override fun visitCall(expression: IrCall): IrExpression {
                super.visitCall(expression)
                val fn = expression.symbol.owner
                if (fn.name.asString()=="jsObject" && fn.fqNameWhenAvailable?.asString()=="dev.kjs.jsObject") {
                    val pairs = expression.arguments.singleOrNull() as? IrVararg ?: return expression
                    val start = expression.startOffset
                    val end = expression.endOffset
                    val items = IrVarargImpl(start,end,pluginContext.irBuiltIns.arrayClass.typeWith(dynamic),dynamic)
                    for (element in pairs.elements) {
                        val pair = element as? IrCall ?: return expression
                        if (pair.symbol.owner.fqNameWhenAvailable?.asString()!="kotlin.to") return expression
                        val key = pair.arguments[0] as? IrConst ?: return expression
                        if (key.value !is String) return expression
                        items.elements.add(key)
                        items.elements.add(checkNotNull(pair.arguments[1]))
                    }
                    val builder = DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,start,end)
                    literals.lower(currentFile,builder,expression.type,items)?.let { return it }
                    return builder.irCall(adapter("dev.kjs.jsObjectData")).apply { arguments[0] = items }
                }
                val owner = fn.parent as? IrClass
                val property = fn.correspondingPropertySymbol?.owner
                val scope=dsl[owner?.classId]
                if (scope!=null) {
                    val member=scope.members[property?.name ?: fn.name]
                    val rule=if (member!=null && property?.setter===fn)
                        member[0].copy(text=member.parts.single { it.kind=="setter" }.text)
                    else member?.get(0)
                    if (rule!=null) {
                        val receiver=checkNotNull(expression.arguments[0])
                        if (rule.text.isEmpty()) return receiver
                        val builder=DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,
                            expression.startOffset,expression.endOffset)
                        val target=adapter(rule.text)
                        return builder.irCall(target,expression.type).apply {
                            arguments[0]=receiver
                            if(rule.parts.isNotEmpty()) arguments[1]=builder.irString(rule.only.text)
                            val rest=target.owner.parameters.lastOrNull()?.varargElementType
                            if (rest==null) {
                                require(arguments.size==expression.arguments.size+rule.parts.size) { "Incompatible DSL member adapter ${rule.text}" }
                                for (i in 1 until expression.arguments.size)
                                    arguments[i+rule.parts.size]=expression.arguments[i]
                            } else {
                                check(arguments.size==2+rule.parts.size)
                                val packed=IrVarargImpl(expression.startOffset,expression.endOffset,target.owner.parameters.last().type,rest)
                                expression.arguments.drop(1).forEach { packed.elements.add(checkNotNull(it)) }
                                arguments[arguments.size-1]=packed
                            }
                        }
                    }
                    // Generic Kotlin extensions may return the projected receiver.
                    // Resolve inherited real methods against the runtime base class.
                    if(fn.isFakeOverride) {
                        val target=fn.resolveFakeOverride()
                        if(target!=null) return DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,
                            expression.startOffset,expression.endOffset).irCall(target.symbol,expression.type).apply {
                            for(i in expression.arguments.indices) arguments[i]=expression.arguments[i]
                            for(i in expression.typeArguments.indices) typeArguments[i]=expression.typeArguments[i]
                        }
                    }
                }
                if (owner?.fqNameWhenAvailable?.asString() != "dev.kjs.jsinfer" &&
                    !owner?.classId.projected() &&
                    (property?.origin as? IrDeclarationOrigin.GeneratedByPlugin)?.pluginKey !is MemberKey) return expression
                val name = (property?.name ?: fn.name).asString()
                val start = expression.startOffset
                val end = expression.endOffset
                val get = property?.getter == fn
                // Fixed-tag views can inherit the selected callable through a
                // fake override. Recover the exact FIR declaration, including
                // the adapter chosen by overload resolution.
                val origin = (fn.origin as? IrDeclarationOrigin.GeneratedByPlugin)?.pluginKey
                    ?: ((fn as? Fir2IrLazySimpleFunction)?.fir?.unwrapFakeOverrides()?.origin as? FirDeclarationOrigin.Plugin)?.key
                if (origin is MemberKey && origin.action == "construct") {
                    val builder = DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,start,end)
                    val values = IrVarargImpl(start,end,pluginContext.irBuiltIns.arrayClass.typeWith(dynamic),dynamic)
                    for (value in expression.arguments.drop(1)) when (value) {
                        is IrVararg -> values.elements.addAll(value.elements)
                        null -> Unit
                        else -> values.elements.add(value)
                    }
                    return builder.irCall(adapter("dev.kjs.constructJs")).apply {
                        type = expression.type
                        arguments[0] = checkNotNull(expression.arguments[0])
                        arguments[1] = values
                    }
                }
                if (fn.isOperator && name == "invoke") {
                    if (origin is InvokeKey) return lowerBinding(expression,origin.binding)
                    check(fn.isExternal) { "Lost the binding for a projected invoke" }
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
                val rest = expression.arguments.lastOrNull() as? IrVararg
                if (property==null && rest!=null && rest.elements.any { it is IrSpreadElement }) {
                    val builder = DeclarationIrBuilder(pluginContext,currentScope!!.scope.scopeOwnerSymbol,start,end)
                    return builder.irBlock(resultType=expression.type) {
                        val target = irTemporary(checkNotNull(expression.arguments[0]))
                        val method = IrDynamicMemberExpressionImpl(start,end,dynamic,name,irGet(target))
                        +IrDynamicOperatorExpressionImpl(start,end,expression.type,IrDynamicOperator.INVOKE).apply {
                            receiver = IrDynamicMemberExpressionImpl(start,end,dynamic,"apply",method)
                            arguments.add(irGet(target))
                            val values = IrVarargImpl(start,end,pluginContext.irBuiltIns.arrayClass.typeWith(dynamic),dynamic)
                            for (arg in expression.arguments.drop(1).dropLast(1)) values.elements.add(checkNotNull(arg))
                            values.elements.addAll(rest.elements)
                            arguments.add(values)
                        }
                    }
                }
                val access = IrDynamicMemberExpressionImpl(start, end, if (get) expression.type else dynamic,
                    name, checkNotNull(expression.arguments.first()))
                if (get) return access
                return IrDynamicOperatorExpressionImpl(start, end, expression.type,
                    if (property == null) IrDynamicOperator.INVOKE else IrDynamicOperator.EQ).apply {
                    receiver = access
                    for (arg in expression.arguments.drop(1)) when (arg) {
                        null -> Unit // zero-argument call through a vararg FIR candidate
                        is IrVararg -> arg.elements.forEach { arguments.add(it as IrExpression) }
                        else -> arguments.add(arg)
                    }
                }
            }
        })
        literals.finish()
    }
}
