package dev.kjs.query

import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.extensions.FirStatusTransformerExtension
import org.jetbrains.kotlin.fir.symbols.impl.FirClassLikeSymbol
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.types.builder.buildResolvedTypeRef

// A JS import can be a value without a callable declaration to refine.
// Resolve the binding after the @JsView key has been read and before the
// first body is checked. Keep the external getter and module identity.
internal class ImportViews(session:FirSession):FirStatusTransformerExtension(session) {
    override fun needTransformStatus(declaration:FirDeclaration) =
        declaration is FirProperty && declaration.status.isExternal && declaration.origin.fromSource &&
            declaration.symbol.callableId?.classId==null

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
