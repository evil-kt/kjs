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
internal class EditorViews(private val session:FirSession) : (TsView,FirRegularClassSymbol?)->ConeClassLikeType {
    private val types=ConcurrentHashMap<TsView,ConeClassLikeType>()
    override fun invoke(view:TsView,owner:FirRegularClassSymbol?):ConeClassLikeType {
        val base=inferId.constructClassLikeType(emptyArray(),false)
        val r=view.registry
        val key=r.named.base(view.id)
        val supplied=r.named.applied(view.id)
        val params=if (r.fullArity && supplied.size<r.arity(key))
            supplied+r.named.arguments(key,supplied).orEmpty() else supplied
        if (r.plan.named[key]?.get(0)?.kind=="type" && params.size>=r.arity(key)) {
            val id=r.namedClass(key,r.named.valueFor(key)!=null)
            val args=params.take(r.arity(key)).map { arg->
                val term=r.project(arg)
                val original=if (term.kind=="shape" && !r.named.knows(term.text)) {
                    val row=r.row(term.text)
                    r.named.structural.singleOrNull { other->
                        val fields=r.row(other).parts
                        fields.size==row.parts.size && fields.zip(row.parts).all { (x,y)->
                            x.text==y.text && x.kind==y.kind && x.readType()==y.readType() &&
                                (!x.writable || x.writeType(r.plan.exactOptional)==y.writeType(r.plan.exactOptional))
                        }
                    }?.let { TsType("shape",it) }
                } else null
                session.tsTypes().type(original ?: term,r,owner)
            }
            return id.constructClassLikeType(args.toTypedArray(),false)
        }
        return anonymous(view,base)
    }

    private fun anonymous(view:TsView,base:ConeClassLikeType):ConeClassLikeType = types.getOrPut(view) {
        val parent=session.symbolProvider.getClassLikeSymbolByClassId(inferId) as? FirRegularClassSymbol
            ?: return@getOrPut base
        val declared=parent.fir
        val original=base.withAttributes(base.attributes.add(view))
        val id=ClassId.topLevel(FqName("dev.kjs.editor.${view.id}.jsinfer"))
        val result=FirRegularClassSymbol(id)
        val parents=readableParents(view)
        buildRegularClass {
            moduleData=declared.moduleData
            origin=FirDeclarationOrigin.Plugin(MemberKey(view.id))
            resolvePhase=FirResolvePhase.BODY_RESOLVE
            status=declared.status
            name=id.shortClassName
            symbol=result
            classKind=declared.classKind
            superTypeRefs.add(buildResolvedTypeRef { coneType=base })
            for (parent in parents) superTypeRefs.add(buildResolvedTypeRef { coneType=parent })
            scopeProvider=EditorScope(declared,original)
        }
        ConeClassLikeLookupTagWithFixedSymbol(id,result).constructClassType(emptyArray(),false)
    }

    private fun readableParents(view:TsView):List<ConeClassLikeType> {
        val r=view.registry
        if (r.named.knows(view.id) || r.invocation(view.id)!=null) return emptyList()
        val fields=r.rows[view.id]?.parts ?: return emptyList()
        if (fields.size !in 1..32) return emptyList()
        val parents=mutableListOf<ConeClassLikeType>()
        for (source in fields) {
            val f=source.copy(parts=source.parts.map { child->
                if (child.kind!="shape" || !r.isImported(child.text) || r.named.knows(child.text) ||
                    r.invocation(child.text)!=null) child
                else r.rows[child.text]?.takeIf { nested->
                    nested.text.isEmpty() && nested.parts.all { it.kind in setOf("var","val","var?","val?") }
                }?.let { r.project(it) } ?: child
            })
            if (f.kind !in setOf("var","val","var?","val?")) continue
            val property=r.project(TsType("record",parts=listOf(f)))
            if (property.text!=view.id) parents.add(invoke(TsView(property.text,r),null))
            if (f.writable) {
                val read=r.project(TsType("record",parts=listOf(f.copy(kind=if(f.optional) "val?" else "val",parts=listOf(f[0])))))
                parents.add(invoke(TsView(read.text,r),null))
            }
        }
        return parents.distinct()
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
