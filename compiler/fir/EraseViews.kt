@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class,
    org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)

package dev.kjs.query

import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.fir.backend.FirMetadataSource
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.types.builder.buildResolvedTypeRef
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.types.*
import org.jetbrains.kotlin.ir.types.impl.*
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.name.ClassId

internal fun ClassId?.projected() = this != null && (editorRow()!=null ||
    shortClassName==inferId.shortClassName && !packageFqName.isRoot &&
        packageFqName.parent().asString()=="dev.kjs.editor" && rowKey.matches(packageFqName.shortName().asString()))

// Run after lowering JS operations, before indexing public signatures.
// A KLIB consumer must never need the producer's generated classifiers.
internal class EraseViews : IrGenerationExtension {
    override fun generate(moduleFragment:IrModuleFragment,pluginContext:IrPluginContext) {
        val registry by lazy { Inference.cli.projection }
        val base by lazy { checkNotNull(pluginContext.referenceClass(inferId)).owner.defaultType }
        fun erase(type:ConeKotlinType):ConeKotlinType {
            if (type.classId.projected()) {
                val key=checkNotNull(type.viewKey(registry))
                return inferId.constructClassLikeType(emptyArray(),type.isMarkedNullable)
                    .withAttributes(ConeAttributes.Empty.add(TsView(key,registry)))
            }
            if(type.typeArguments.isEmpty()) return type
            val args=type.typeArguments.map { arg->
                val value=arg.type ?: return@map arg
                val t=erase(value)
                if(t===value) arg else when(arg) {
                    is ConeKotlinTypeProjectionIn -> ConeKotlinTypeProjectionIn(t)
                    is ConeKotlinTypeProjectionOut -> ConeKotlinTypeProjectionOut(t)
                    else -> t
                }
            }
            return if(args.indices.all { args[it]===type.typeArguments[it] }) type else type.withArguments(args.toTypedArray())
        }
        fun ref(input:FirTypeRef):FirTypeRef {
            if(input !is FirResolvedTypeRef) return input
            val t=erase(input.coneType)
            return if (t===input.coneType) input else buildResolvedTypeRef { source=input.source; coneType=t }
        }
        fun metadata(d:FirDeclaration) {
            when(d) {
                is FirRegularClass -> {
                    d.replaceSuperTypeRefs(d.superTypeRefs.filterNot { (it as? FirResolvedTypeRef)?.coneType?.classId.projected() })
                    d.declarations.forEach(::metadata)
                }
                is FirTypeAlias -> d.replaceExpandedTypeRef(ref(d.expandedTypeRef))
                is FirCallableDeclaration -> {
                    d.replaceReturnTypeRef(ref(d.returnTypeRef))
                    d.receiverParameter?.let { it.replaceTypeRef(ref(it.typeRef)) }
                    if (d is FirFunction) d.valueParameters.forEach(::metadata)
                }
                else -> Unit
            }
        }
        for(file in moduleFragment.files) {
            val source=(file.metadata as? FirMetadataSource)?.fir as? FirFile
            if (file.declarations.isNotEmpty() && file.declarations.all {
                val key=(it.origin as? IrDeclarationOrigin.GeneratedByPlugin)?.pluginKey
                key is MemberKey || key===EditorKey
            }) {
                file.declarations.clear()
                source?.replaceDeclarations(emptyList())
                continue
            }
            // The resident compiler reuses this FIR graph across edits. Its
            // internal cache is never published as a downstream KLIB.
            if(System.getenv("KJS_PUBLIC_INDEX")==null) source?.declarations?.forEach(::metadata)
            for(c in file.declarations.filterIsInstance<IrClass>()) {
                if(c.superTypes.none { it.classOrNull?.owner?.classId.projected() }) continue
                c.superTypes=c.superTypes.filterNot { it.classOrNull?.owner?.classId.projected() }
                for (fn in c.declarations.filterIsInstance<IrSimpleFunction>())
                    fn.overriddenSymbols=fn.overriddenSymbols.filterNot { (it.owner.parent as? IrClass)?.classId.projected() }
            }
        }
        moduleFragment.remapTypes(object:TypeRemapper {
            override fun enterScope(irTypeParametersContainer:IrTypeParametersContainer) {}
            override fun leaveScope() {}
            override fun remapType(type:IrType):IrType {
                if(type !is IrSimpleType) return type
                if(type.classOrNull?.owner?.classId.projected()) return if(type.isMarkedNullable()) base.makeNullable() else base
                if(type.arguments.isEmpty()) return type
                val args=type.arguments.map { arg ->
                    if (arg !is IrTypeProjection) return@map arg
                    val t=remapType(arg.type)
                    if(t===arg.type) arg else makeTypeProjection(t,arg.variance)
                }
                return if(args.indices.all { args[it]===type.arguments[it] }) type else type.buildSimpleType { arguments=args }
            }
        })
    }
}
