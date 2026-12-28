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
        val scopes by lazy { Inference.cli.dslScopes }
        val base by lazy { checkNotNull(pluginContext.referenceClass(inferId)).owner.defaultType }
        fun erase(type:ConeKotlinType):ConeKotlinType {
            scopes[type.classId]?.let { return it.carrier.constructClassLikeType(emptyArray(),type.isMarkedNullable) }
            if (type.classId.projected()) {
                val key=checkNotNull(type.viewKey(registry))
                return inferId.constructClassLikeType(emptyArray(),type.isMarkedNullable)
                    .withAttributes(ConeAttributes.Empty.add(TsView(key,registry)))
            }
            return type.mapViewArguments(::erase)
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
                    if (d is FirNamedFunction) for (p in d.typeParameters) {
                        val bounds=p.bounds.map(::ref)
                        if (bounds!=p.bounds) p.replaceBounds(bounds)
                    }
                }
                else -> Unit
            }
        }
        for(file in moduleFragment.files) {
            val source=(file.metadata as? FirMetadataSource)?.fir as? FirFile
            if (file.declarations.isNotEmpty() && file.declarations.all {
                val key=(it.origin as? IrDeclarationOrigin.GeneratedByPlugin)?.pluginKey
                key is MemberKey || key===EditorKey || key===DslKey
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
                val id=type.classOrNull?.owner?.classId
                scopes[id]?.let { scope ->
                    val runtime=checkNotNull(pluginContext.referenceClass(scope.carrier)).owner.defaultType
                    return if(type.isMarkedNullable()) runtime.makeNullable() else runtime
                }
                if(id.projected()) return if(type.isMarkedNullable()) base.makeNullable() else base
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
