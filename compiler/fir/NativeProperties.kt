@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)

package dev.kjs.query

import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.backend.common.lower.DeclarationIrBuilder
import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.descriptors.DescriptorVisibilities
import org.jetbrains.kotlin.ir.builders.*
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.IrBlockBody
import org.jetbrains.kotlin.ir.expressions.IrConst
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.name.CallableId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.name.Name

// Let the JS backend decide whether a property needs accessor dispatch.
// Annotating the property keeps the ordinary Kotlin getter/setter ABI. An
// annotation on the entire class would also export its constructor.
internal class NativeProperties : IrGenerationExtension {
    override fun generate(moduleFragment: IrModuleFragment, pluginContext: IrPluginContext) {
        val annotation = jsNameId.asSingleFqName()
        val ignore = FqName("kotlin.js.JsExport.Ignore")
        val jsName by lazy { pluginContext.referenceConstructors(jsNameId).single() }
        val finish by lazy {
            pluginContext.referenceFunctions(CallableId(FqName("dev.kjs"), Name.identifier("finishJsProperties"))).singleOrNull()
        }
        fun IrProperty.explicit() = getAnnotation(annotation)?.arguments?.filterIsInstance<IrConst>()
            ?.firstOrNull()?.value as? String
        fun visit(klass: IrClass) {
            if (klass.isExternal || klass.isExpect || klass.isValue) return
            klass.declarations.filterIsInstance<IrClass>().forEach(::visit)
            if (klass.kind != ClassKind.CLASS || klass.origin != IrDeclarationOrigin.DEFINED) return
            val properties = klass.declarations.filterIsInstance<IrProperty>().filter {
                !it.isFakeOverride && !it.isExternal && !it.isExpect && !it.isConst &&
                    it.getter?.parameters?.none { p -> p.kind == IrParameterKind.ExtensionReceiver } == true
            }
            if (properties.isEmpty()) return
            val visible = mutableListOf<String>()
            val readonly = mutableListOf<String>()
            var hide = false
            for (property in properties) {
                val explicit = property.explicit()
                val name = explicit ?: property.name.asString()
                if (property.visibility != DescriptorVisibilities.PUBLIC || property.hasAnnotation(ignore) ||
                    !nativePropertyName(name)) {
                    if (property.backingField != null) hide = true
                    continue
                }
                val getter = property.getter ?: continue
                val setter = property.setter
                val restricted = setter != null && setter.visibility != DescriptorVisibilities.PUBLIC
                if (restricted && getter.origin == IrDeclarationOrigin.DEFAULT_PROPERTY_ACCESSOR)
                    getter.origin = IrDeclarationOrigin.DEFINED
                if (explicit == null && property.overriddenSymbols.all {
                        (it.owner.parent as? IrClass)?.kind == ClassKind.INTERFACE
                    } && !getter.hasAnnotation(annotation) &&
                    setter?.hasAnnotation(annotation) != true) {
                    val builder = DeclarationIrBuilder(pluginContext,getter.symbol,property.startOffset,property.endOffset)
                    property.annotations += builder.irAnnotation(jsName).apply {
                        arguments[0] = builder.irString(name)
                    }
                }
                visible += name
                if (property.backingField != null) {
                    if (!property.isVar && !property.isDelegated) readonly += name
                    if (property.isDelegated || restricted || getter.origin != IrDeclarationOrigin.DEFAULT_PROPERTY_ACCESSOR ||
                        setter != null && setter.origin != IrDeclarationOrigin.DEFAULT_PROPERTY_ACCESSOR ||
                        property.modality != org.jetbrains.kotlin.descriptors.Modality.FINAL || property.overriddenSymbols.isNotEmpty())
                        hide = true
                }
            }
            if (!hide && readonly.isEmpty()) return
            val helper = finish ?: return
            val receiver = klass.thisReceiver ?: return
            // Preserve all fields initialized by a base constructor, including
            // foreign bases. Only names belonging to this class can be hidden.
            val hidden = if (hide) properties.mapNotNull { it.backingField?.name?.asString() }.filter(::nativePropertyName) else emptyList()
            for (ctor in klass.constructors) {
                val body = ctor.body as? IrBlockBody ?: continue
                val builder = DeclarationIrBuilder(pluginContext,ctor.symbol,ctor.startOffset,ctor.endOffset)
                body.statements += builder.irCall(helper).apply {
                    arguments[0] = builder.irGet(receiver)
                    arguments[1] = builder.irString(visible.joinToString("|"))
                    arguments[2] = builder.irString(readonly.joinToString("|"))
                    arguments[3] = builder.irString(hidden.joinToString("|"))
                }
            }
        }
        for (file in moduleFragment.files) file.declarations.filterIsInstance<IrClass>().forEach(::visit)
    }
}
