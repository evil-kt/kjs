package dev.kjs.query

import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.extensions.FirStatusTransformerExtension
import org.jetbrains.kotlin.fir.symbols.impl.FirClassLikeSymbol
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.types.builder.buildResolvedTypeRef

// Enter and leave nested views symmetrically without dropping projections.
// Reuse the original type and arguments for the ordinary Kotlin case.
internal inline fun ConeKotlinType.mapViewArguments(transform:(ConeKotlinType)->ConeKotlinType):ConeKotlinType {
    var changed:Array<ConeTypeProjection>?=null
    for ((index,arg) in typeArguments.withIndex()) {
        val child=arg.type ?: continue
        val next=transform(child)
        if (next===child) continue
        val args=changed ?: Array(typeArguments.size) { typeArguments[it] }.also { changed=it }
        args[index]=when (arg) {
            is ConeKotlinTypeProjectionIn -> ConeKotlinTypeProjectionIn(next)
            is ConeKotlinTypeProjectionOut -> ConeKotlinTypeProjectionOut(next)
            else -> next
        }
    }
    return changed?.let { withArguments(it) } ?: this
}

// A JS import can be a value without a callable declaration to refine.
// Resolve the binding after the @JsView key has been read and before the
// first body is checked. Keep the external getter and module identity.
internal class ImportViews(session:FirSession,private val enabled:Boolean):FirStatusTransformerExtension(session) {
    override fun needTransformStatus(declaration:FirDeclaration) =
        enabled && declaration.origin.fromSource && when (declaration) {
            is FirProperty -> declaration.status.isExternal && declaration.symbol.callableId?.classId==null
            is FirNamedFunction -> !declaration.status.isExternal
            else -> false
        }

    // An explicit @JsView in Kotlin source has a type attribute but no member
    // scope. Give the parameter the same session-local type as a call result.
    override fun transformStatus(status:FirDeclarationStatus, function:FirNamedFunction,
        containingClass:FirClassLikeSymbol<*>?, isLocal:Boolean):FirDeclarationStatus {
        fun restore(t:ConeKotlinType):ConeKotlinType {
            if (t.classId==inferId) {
                val view=t.attributes[TsView::class] ?: return t
                val type=session.tsTypes().type(TsType("shape",view.id),view.registry)
                return if (t.isMarkedNullable) type.withNullability(true,session.typeContext) else type
            }
            return t.mapViewArguments(::restore)
        }
        fun resolve(ref:FirTypeRef):FirTypeRef {
            if (ref !is FirResolvedTypeRef) return ref
            val restored=restore(ref.coneType)
            return if(restored===ref.coneType) ref else buildResolvedTypeRef { source=ref.source; coneType=restored }
        }
        for(parameter in function.valueParameters) {
            val type=resolve(parameter.returnTypeRef)
            if (type!==parameter.returnTypeRef) parameter.replaceReturnTypeRef(type)
        }
        for(parameter in function.typeParameters) {
            val bounds=parameter.bounds.map(::resolve)
            if (bounds!=parameter.bounds) parameter.replaceBounds(bounds)
        }
        return status
    }

    override fun transformStatus(status:FirDeclarationStatus,property:FirProperty,
        containingClass:FirClassLikeSymbol<*>?,isLocal:Boolean):FirDeclarationStatus {
        val ref=property.returnTypeRef as? FirResolvedTypeRef ?: return status
        val types=session.tsTypes()
        fun resolve(t:ConeKotlinType):ConeKotlinType {
            if (t.classId==arrayId) {
                val arg=t.typeArguments.singleOrNull() ?: return t
                val child=arg.type ?: return t
                val expanded=resolve(child)
                return if(expanded===child) t else t.withArguments(arrayOf(
                    if(arg is ConeKotlinTypeProjectionOut) ConeKotlinTypeProjectionOut(expanded) else expanded))
            }
            if (t.classId!=inferId) return t
            val key=t.viewKey() ?: return t
            val r=types.projection ?: return t
            val term=r.plan.named[key]?.get(2)
            val view=try {
                if (term?.kind=="ref") r.project(TypeOperations(r.plan,r.rows).result(term,emptyMap(),null))
                else r.named.nativeAlias(key,emptyList())
            } catch (_:NoRule) { null }
            val type=types.type(view ?: TsType("shape",key),r)
            return if(t.isMarkedNullable) type.withNullability(true,session.typeContext) else type
        }
        val type=resolve(ref.coneType)
        if(type!==ref.coneType) {
            val next=buildResolvedTypeRef { source=ref.source; coneType=type }
            property.replaceReturnTypeRef(next)
            property.getter?.replaceReturnTypeRef(next)
        }
        return status
    }
}
