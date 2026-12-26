@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.fir.scopes.DelicateScopeAPI::class)

package dev.kjs.query

import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.declarations.builder.buildRegularClass
import org.jetbrains.kotlin.fir.resolve.ScopeSession
import org.jetbrains.kotlin.fir.resolve.providers.symbolProvider
import org.jetbrains.kotlin.fir.scopes.*
import org.jetbrains.kotlin.fir.symbols.impl.*
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.types.builder.buildResolvedTypeRef
import org.jetbrains.kotlin.name.*
import java.util.concurrent.ConcurrentHashMap

// A fixed lookup tag can own a member scope without changing Kotlin's
// global scope lookup. No source file, KLIB or public declaration is created.
internal class EditorViews(private val session:FirSession) : (TsView)->ConeClassLikeType {
    private val types=ConcurrentHashMap<TsView,ConeClassLikeType>()
    override fun invoke(view:TsView):ConeClassLikeType = types.computeIfAbsent(view) {
        val base=inferId.constructClassLikeType(emptyArray(),false)
        val parent=session.symbolProvider.getClassLikeSymbolByClassId(inferId) as? FirRegularClassSymbol
            ?: return@computeIfAbsent base
        val declared=parent.fir
        val original=base.withAttributes(base.attributes.add(view))
        val id=ClassId.topLevel(FqName("dev.kjs.editor.${view.id}.jsinfer"))
        val result=FirRegularClassSymbol(id)
        buildRegularClass {
            moduleData=declared.moduleData
            origin=FirDeclarationOrigin.Plugin(MemberKey(view.id))
            resolvePhase=FirResolvePhase.BODY_RESOLVE
            status=declared.status
            name=id.shortClassName
            symbol=result
            classKind=declared.classKind
            superTypeRefs.add(buildResolvedTypeRef { coneType=base })
            scopeProvider=EditorScope(declared,original)
        }
        ConeClassLikeLookupTagWithFixedSymbol(id,result).constructClassType(emptyArray(),false)
    }
}

private class EditorScope(private val original:FirRegularClass, private val type:ConeClassLikeType) : FirScopeProvider() {
    override fun getUseSiteMemberScope(klass:FirClass,useSiteSession:FirSession,scopeSession:ScopeSession,
            memberRequiredPhase:FirResolvePhase?):FirTypeScope {
        val base=original.scopeProvider.getUseSiteMemberScope(original,useSiteSession,scopeSession,memberRequiredPhase)
        return members(base,type,useSiteSession,scopeSession) ?: base
    }
    override fun getTypealiasConstructorScope(typeAlias:FirTypeAlias,useSiteSession:FirSession,scopeSession:ScopeSession)=
        original.scopeProvider.getTypealiasConstructorScope(typeAlias,useSiteSession,scopeSession)
    override fun getStaticCallableMemberScope(klass:FirClass,useSiteSession:FirSession,scopeSession:ScopeSession)=null
    override fun getStaticCallableMemberScopeForBackend(klass:FirClass,useSiteSession:FirSession,scopeSession:ScopeSession)=null
    override fun getNestedClassifierScope(klass:FirClass,useSiteSession:FirSession,scopeSession:ScopeSession)=null
}
