@file:OptIn(
    org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class,
    org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class,
)

package dev.kjs.reflection.compiler

import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.backend.common.lower.DeclarationIrBuilder
import org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar
import org.jetbrains.kotlin.config.CompilerConfiguration
import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.descriptors.DescriptorVisibilities
import org.jetbrains.kotlin.descriptors.Modality
import org.jetbrains.kotlin.ir.builders.*
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.expressions.impl.*
import org.jetbrains.kotlin.ir.types.*
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.name.FqName

private const val RUNTIME = "dev.kjs.reflection"

class ReflectionRegistrar : CompilerPluginRegistrar() {
    override val pluginId = "dev.kjs.reflection"
    override val supportsK2 = true

    override fun ExtensionStorage.registerExtensions(configuration: CompilerConfiguration) {
        IrGenerationExtension.registerExtension(ReflectionPass())
    }
}

private class ReflectionPass : IrGenerationExtension {
    override fun generate(moduleFragment: IrModuleFragment, pluginContext: IrPluginContext) {
        val functions = moduleFragment.files.flatMap { it.declarations }.filterIsInstance<IrSimpleFunction>()
        fun runtime(name: String) = functions.single { it.fqNameWhenAvailable?.asString() == "$RUNTIME.$name" }
        val document = runtime("generatedDocument")
        val mode = System.getenv("KJS_REFLECT_MODE") ?: "marked"
        require(mode in listOf("marked","describe","schema","all")) { "Invalid reflection mode: $mode" }
        val classes = mutableListOf<IrClass>()
        fun collect(c: IrClass) {
            if (c.visibility != DescriptorVisibilities.PUBLIC || c.isExternal || c.isExpect ||
                c.kind == ClassKind.ANNOTATION_CLASS || c.fqNameWhenAvailable == null) return
            if (mode == "all" || c.hasAnnotation(FqName("$RUNTIME.Reflect"))) classes.add(c)
            c.declarations.filterIsInstance<IrClass>().forEach(::collect)
        }
        for (file in moduleFragment.files) {
            if (file.packageFqName.asString() == RUNTIME) continue
            file.declarations.filterIsInstance<IrClass>().forEach(::collect)
        }
        val emitter = Emitter(pluginContext,::runtime,mode == "marked" || mode == "all")
        val records = classes.sortedBy { it.fqNameWhenAvailable?.asString() }.map(emitter::descriptor)
        val json = encode(mapOf("version" to 1,"mode" to mode,"module" to moduleFragment.name.asString(),
            "classes" to records, "actionCount" to emitter.size))
        document.body = DeclarationIrBuilder(pluginContext,document.symbol).irBlockBody {
            +irReturn(irString(json))
        }
        if (mode != "schema") emitter.finish()
    }
}

// The generated switch links directly to Kotlin symbols, before JS lowering
// or DCE. No JS field spelling, class constructor name or mangled method
// suffix is inferred or persisted in the schema.
private class Emitter(
    private val context: IrPluginContext,
    runtime: (String) -> IrSimpleFunction,
    private val live: Boolean,
) {
    private val dispatch by lazy { runtime("generatedDispatch") }
    private val argument by lazy { runtime("argumentAt") }
    private val b by lazy { DeclarationIrBuilder(context,dispatch.symbol) }
    private val cases = mutableListOf<IrBranch>()
    private val slot get() = dispatch.parameters[0]
    private val target get() = dispatch.parameters[1]
    private val args get() = dispatch.parameters[2]
    val size get() = cases.size

    private fun add(expression: IrExpression): Int {
        val index = cases.size
        cases.add(b.irBranch(b.irEquals(b.irGet(slot),b.irInt(index)),b.irImplicitCast(expression,dispatch.returnType)))
        return index
    }

    fun finish() {
        dispatch.body = b.irBlockBody {
            +irReturn(if (cases.isEmpty()) b.irNull() else irWhen(dispatch.returnType,cases + b.irElseBranch(b.irNull())))
        }
    }

    fun descriptor(cls: IrClass): Fields {
        val name = cls.fqNameWhenAvailable!!.asString()
        val erasures = cls.typeParameters.map { context.irBuiltIns.anyNType }
        val owner = cls.typeWith(erasures)
        val unbounded = cls.typeParameters.all { p -> p.superTypes.all { it == context.irBuiltIns.anyNType } }
        val supported = live && !cls.isValue && !cls.isInner
        val classRef = if (supported) add(IrClassReferenceImpl(b.startOffset,b.endOffset,
            context.irBuiltIns.kClassClass.typeWith(owner),cls.symbol,owner)) else null
        val check = if (supported) add(b.irIs(b.irGet(target),owner)) else null
        val singleton = if (supported && cls.kind == ClassKind.OBJECT) add(b.irGetObject(cls.symbol)) else null

        fun exclusion(fn: IrFunction): String? = when {
            !live -> "schemaOnly"
            !supported -> "unsupportedClass"
            !unbounded -> "boundedGenericClass"
            fn.visibility != DescriptorVisibilities.PUBLIC -> "nonPublic"
            fn is IrConstructor && (cls.kind != ClassKind.CLASS ||
                cls.modality !in listOf(Modality.FINAL,Modality.OPEN)) -> "notConstructible"
            fn is IrSimpleFunction && fn.isSuspend -> "suspend"
            fn.typeParameters.isNotEmpty() -> "genericCallable"
            fn.parameters.any { it.varargElementType != null } -> "vararg"
            fn.parameters.any { it.kind !in listOf(IrParameterKind.Regular,IrParameterKind.DispatchReceiver) } -> "extraReceiver"
            else -> null
        }

        fun emit(fn: IrFunction, omitted: Set<Int> = emptySet()): Int {
            val result = if (fn is IrConstructor) b.irCallConstructor(fn.symbol,erasures)
                else b.irCall((fn as IrSimpleFunction).symbol)
            var index = 0
            for ((position,p) in fn.parameters.withIndex()) {
                if (p.kind == IrParameterKind.DispatchReceiver) {
                    result.arguments[position] = b.irAs(b.irGet(target),owner)
                } else {
                    val i = index++
                    if (i in omitted) continue // Kotlin itself lowers default values.
                    val value = b.irCall(argument.symbol).apply {
                        arguments[0] = b.irGet(args)
                        arguments[1] = b.irInt(i)
                    }
                    result.arguments[position] = b.irAs(value,p.type.substitute(cls.typeParameters,erasures))
                }
            }
            result.type = fn.returnType.substitute(cls.typeParameters,erasures)
            return add(result)
        }

        fun callable(fn: IrFunction): Fields {
            val doc = describeFunction(fn)
            exclusion(fn)?.let { return doc + ("disabled" to it) }
            val values = fn.values()
            val defaults = values.indices.filter { values[it].defaultValue != null }
            // Limit growth on generated copy() or DTOs with many defaults.
            // Missing values cannot be emulated by passing null/undefined.
            val variants = mutableListOf<Set<Int>>(emptySet())
            if (defaults.size <= 4) {
                for (i in defaults) variants.addAll(variants.map { it + i })
            } else {
                for (i in values.indices.reversed()) {
                    if (i !in defaults) break
                    variants.add(variants.last() + i)
                }
            }
            val slots = variants.associate { omitted ->
                values.indices.joinToString("") { if (it in omitted) "_" else "x" } to emit(fn,omitted)
            }
            return doc + mapOf("defaults" to if (defaults.size <= 4) "subsets" else "trailing", "slots" to slots)
        }

        val constructors = cls.declarations.filterIsInstance<IrConstructor>().sortedBy(::signature).map(::callable)
        val props = cls.declarations.filterIsInstance<IrProperty>().filterNot { it.isFakeOverride }
            .sortedBy { it.name.asString() }.map { property ->
                fun slot(fn: IrSimpleFunction?) = fn?.takeIf { exclusion(it) == null }?.let { emit(it) }
                describeProperty(property) + mapOf("read" to slot(property.getter),"write" to slot(property.setter))
            }
        val functions = cls.declarations.filterIsInstance<IrSimpleFunction>().filterNot { it.isFakeOverride }
            .sortedBy(::signature).map(::callable)
        return mapOf("name" to name,"simpleName" to cls.name.asString(),"kind" to cls.kind.name,
            "visibility" to cls.visibility.name,"modality" to cls.modality.name,
            "data" to cls.isData,"inner" to cls.isInner,"companion" to cls.isCompanion,"value" to cls.isValue,
            "parameters" to describeParameters(cls.typeParameters),
            "superTypes" to cls.superTypes.map(::describeType),
            "annotations" to annotations(cls),
            "classRef" to classRef,"check" to check,"singleton" to singleton,
            "constructors" to constructors,"properties" to props,"functions" to functions)
    }
}
