@file:OptIn(org.jetbrains.kotlin.fir.SessionConfiguration::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.fir.scopes.DelicateScopeAPI::class,
    org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)
package dev.kjs.query

import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.declarations.builder.FirRegularClassBuilder
import org.jetbrains.kotlin.fir.deserialization.FirDeserializationExtension
import org.jetbrains.kotlin.fir.resolve.ScopeSession
import org.jetbrains.kotlin.fir.resolve.ScopeSessionKey
import org.jetbrains.kotlin.fir.scopes.*
import org.jetbrains.kotlin.fir.scopes.impl.FirFakeOverrideGenerator
import org.jetbrains.kotlin.fir.symbols.impl.FirPropertySymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirVariableSymbol
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.Name

internal fun FirSession.installPropertyViews() {
    if (kind==FirSession.Kind.Library) register<FirDeserializationExtension>(PropertyViews(this))
}

// The library can be shared by multiple source sessions. Only attach a
// scope provider here. Resolve the view in the requesting session.
private class PropertyViews(session:FirSession):FirDeserializationExtension(session) {
    override fun FirRegularClassBuilder.configureDeserializedClass(classId:ClassId) {
        if (declarations.any { it is FirProperty &&
                (it.returnTypeRef as? FirResolvedTypeRef)?.coneType?.viewKey()!=null })
            scopeProvider=PropertyScope(scopeProvider)
    }
}

private object PropertyKey:ScopeSessionKey<FirPropertySymbol,FirPropertySymbol>()
private class PropertyScope(private val original:FirScopeProvider):FirScopeProvider() {
    override fun getUseSiteMemberScope(klass:FirClass,useSiteSession:FirSession,scopeSession:ScopeSession,
        memberRequiredPhase:FirResolvePhase?):FirTypeScope {
        val base=original.getUseSiteMemberScope(klass,useSiteSession,scopeSession,memberRequiredPhase)
        val mapping=useSiteSession.tsTypesOrNull() ?: return base
        return object:FirDelegatingTypeScope(base) {
            override fun withReplacedSessionOrNull(newSession:FirSession,newScopeSession:ScopeSession):FirDelegatingTypeScope? = null
            override fun processPropertiesByName(name:Name,processor:(FirVariableSymbol<*>)->Unit) {
                base.processPropertiesByName(name) { p->
                    if(p !is FirPropertySymbol) processor(p)
                    else processor(scopeSession.getOrBuild(p,PropertyKey) {
                        val type=mapping.restore(p.fir.returnTypeRef) ?: return@getOrBuild p
                        val receiver=p.fir.dispatchReceiverType as? ConeClassLikeType ?: return@getOrBuild p
                        FirFakeOverrideGenerator.createSubstitutionOverrideProperty(useSiteSession,
                            FirFakeOverrideGenerator.createSymbolForSubstitutionOverride(p),
                            p.fir, receiver.lookupTag, receiver, FirDeclarationOrigin.SubstitutionOverride.CallSite,
                            newReturnType=type)
                    })
                }
            }
        }
    }
    override fun getTypealiasConstructorScope(typeAlias:FirTypeAlias,useSiteSession:FirSession,scopeSession:ScopeSession)=
        original.getTypealiasConstructorScope(typeAlias,useSiteSession,scopeSession)
    override fun getStaticCallableMemberScope(klass:FirClass,useSiteSession:FirSession,scopeSession:ScopeSession)=
        original.getStaticCallableMemberScope(klass,useSiteSession,scopeSession)
    override fun getStaticCallableMemberScopeForBackend(klass:FirClass,useSiteSession:FirSession,scopeSession:ScopeSession)=
        original.getStaticCallableMemberScopeForBackend(klass,useSiteSession,scopeSession)
    override fun getNestedClassifierScope(klass:FirClass,useSiteSession:FirSession,scopeSession:ScopeSession)=
        original.getNestedClassifierScope(klass,useSiteSession,scopeSession)
}
