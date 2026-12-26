@file:Suppress("INVISIBLE_MEMBER", "INVISIBLE_REFERENCE")
@file:OptIn(org.jetbrains.kotlin.fir.extensions.FirExtensionApiInternals::class,
    org.jetbrains.kotlin.fir.scopes.DelicateScopeAPI::class,
    org.jetbrains.kotlin.fir.extensions.ExperimentalTopLevelDeclarationsGenerationApi::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)

package dev.kjs.query

import org.jetbrains.kotlin.GeneratedDeclarationKey
import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.descriptors.Modality
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.ownerGenerator
import org.jetbrains.kotlin.fir.extensions.*
import org.jetbrains.kotlin.fir.plugin.*
import org.jetbrains.kotlin.fir.scopes.FirTypeScope
import org.jetbrains.kotlin.fir.symbols.impl.*
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.*
import java.util.concurrent.ConcurrentHashMap

internal object EditorKey:GeneratedDeclarationKey()
internal fun TypeProjection.namedClass(key:String,runtime:Boolean)=ClassId.topLevel(FqName(
    EDITOR_TYPES+(if (runtime) "runtime." else "")+key+"."+(editorNames[key] ?: "JsType")))
internal fun TypeProjection.arity(key:String):Int {
    bindingRecords.byId[key]?.let { return it.variables.size }
    val params=plan.named[key]?.get(1)?.parts.orEmpty()
    if (fullArity) return params.size
    return minOf(params.size,maxOf(1,params.indexOfLast { it[1]==TsType.missing }+1))
}

internal class EditorDeclarations(session:FirSession,private val registrar:QueryRegistrar):
    FirDeclarationGenerationExtension(session) {
    // Keep record fields out of the Kotlin inheritance contract: an Int
    // property can supply readonly number but cannot override Double.
    private val extensions by lazy { registrar.client(session)?.packages.orEmpty().map(::FqName).toSet() }
    private val registry get() = registrar.client(session)?.projection
    private val scopes=ConcurrentHashMap<FirRegularClassSymbol,RowScope>()
    private val shapes by lazy { registry?.named?.structural.orEmpty() }
    private val byName by lazy {
        val r=registry
        if (r==null) emptyMap() else shapes.flatMap { id->r.row(id).parts.map { id to it } }
            .groupBy { it.second.text }
    }
    override fun hasPackage(packageFqName:FqName)=packageFqName in extensions || packageFqName.asString().startsWith(EDITOR_TYPES)
    override fun getTopLevelCallableIds():Set<CallableId> {
        return extensions.flatMapTo(mutableSetOf()) { pkg->byName.keys.map { CallableId(pkg,Name.identifier(it)) } }
    }
    override fun getTopLevelClassIds():Set<ClassId> {
        val r=registry ?: return emptySet()
        return buildSet {
            for (id in r.bindingRecords.byId.keys) add(r.namedClass(id,false))
            for ((id,d) in r.plan.named) if (d[0].kind=="type") {
                add(r.namedClass(id,false))
                if (r.named.valueFor(id)!=null) add(r.namedClass(id,true))
            }
        }
    }
    override fun generateTopLevelClassLikeDeclaration(classId:ClassId):FirRegularClassSymbol? {
        val id=classId.editorRow() ?: return null
        val r=registry ?: return null
        val runtime=classId==r.namedClass(id,true)
        if ((r.plan.named[id]?.get(0)?.kind!="type" && id !in r.bindingRecords.byId) || classId!=r.namedClass(id,runtime) ||
            runtime && r.named.valueFor(id)==null) return null
        val kind=if (runtime && r.named.constructor(id,null)!=null) ClassKind.CLASS else ClassKind.INTERFACE
        val result=createTopLevelClass(classId,EditorKey,kind) {
            modality=if(kind==ClassKind.CLASS) Modality.OPEN else Modality.ABSTRACT
            status { isExternal=true }
            repeat(r.arity(id)) { typeParameter(Name.identifier("T"+it)) }
            superType(inferId.constructClassLikeType(emptyArray(),false))
            // The runtime carrier may flow to a type-only re-export of
            // the same declaration. The reverse cannot grant a constructor.
            if (runtime) superType { typeParameterRefs -> r.namedClass(id,false).constructClassLikeType(typeParameterRefs.map {
                it.symbol.constructType(emptyArray(),false)
            }.toTypedArray(),false) }
            if (id !in r.bindingRecords.byId && !r.named.generic(id) && (!runtime || kind==ClassKind.CLASS)) for (other in shapes) if (other!=id) {
                val a=TsView(id,r)
                val b=TsView(other,r)
                if (a.isSubtypeOf(b) && (id !in shapes || !b.isSubtypeOf(a) || r.row(id).parts.size>r.row(other).parts.size))
                    superType(r.namedClass(other,false).constructClassLikeType(emptyArray(),false))
            }
            if (kind==ClassKind.CLASS && !r.named.generic(id)) {
                val parent=r.plan.named[id]?.get(0)?.parts?.firstOrNull { it.kind=="baseClass" }?.text
                if (parent!=null && parent!=id && r.named.constructor(parent,null)!=null && !r.named.generic(parent)) superType(r.namedClass(parent,true).constructClassLikeType(emptyArray(),false))
            }
        }
        // The parent is ours. Its companion must be visible before K2
        // resolves a value use such as identity(Store).
        if (runtime) result.replaceCompanionObjectSymbol(createCompanionObject(result.symbol,EditorKey) {
            status { isExternal=true }
            superType(inferId.constructClassLikeType(emptyArray(),false))
        }.also { it.ownerGenerator=this }.symbol)
        return result.symbol
    }
    override fun getNestedClassifiersNames(classSymbol:FirClassSymbol<*>,context:DeclarationGenerationContext.Nested):Set<Name> {
        val key=classSymbol.classId.editorRow() ?: return emptySet()
        return if (classSymbol.classId==registry?.namedClass(key,true)) setOf(SpecialNames.DEFAULT_NAME_FOR_COMPANION_OBJECT) else emptySet()
    }
    override fun generateNestedClassLikeDeclaration(owner:FirClassSymbol<*>,name:Name,context:DeclarationGenerationContext.Nested):FirRegularClassSymbol? {
        if (name !in getNestedClassifiersNames(owner,context)) return null
        return (owner as? FirRegularClassSymbol)?.fir?.companionObjectSymbol
    }

    private fun scope(owner:FirClassSymbol<*>?):RowScope? {
        val symbol=owner as? FirRegularClassSymbol ?: return null
        val id=symbol.classId.editorRow() ?: return null
        val r=registry ?: return null
        if (!symbol.classId.isNestedClass && (id in shapes || symbol.classId==r.namedClass(id,true))) return null
        return scopes.computeIfAbsent(symbol) {
            val key=if (symbol.classId.isNestedClass) checkNotNull(r.named.valueFor(id))
                else if (!r.named.generic(id)) id else {
                    val args=List(r.arity(id)) { TsType("kotlin","dev.kjs.editor.param.T"+it) }
                    r.named.specialize(id,args+r.named.arguments(id,args).orEmpty())
                }
            RowScope(FirTypeScope.Empty,session,TsView(key,r),symbol)
        }
    }
    override fun getCallableNamesForClass(classSymbol:FirClassSymbol<*>,context:DeclarationGenerationContext.Member) =
        scope(classSymbol)?.getCallableNames().orEmpty()
    override fun generateProperties(callableId:CallableId,context:DeclarationGenerationContext.Member?):List<FirPropertySymbol> {
        if(context!=null) return buildList { scope(context.owner)?.processPropertiesByName(callableId.callableName) { if(it is FirPropertySymbol) add(it) } }
        if(callableId.packageName !in extensions) return emptyList()
        val r=registry ?: return emptyList()
        return byName[callableId.callableName.asString()].orEmpty().map { (id,field)->
            createTopLevelProperty(MemberKey(id),callableId,session.tsTypes().type(field.readType(),r).asProjectedMember(),
                isVal=!field.writable,hasBackingField=false) {
                extensionReceiverType(r.namedClass(id,false).constructClassLikeType(emptyArray(),false))
                status { isExternal=true }
            }.symbol
        }
    }
    override fun generateFunctions(callableId:CallableId,context:DeclarationGenerationContext.Member?):List<FirNamedFunctionSymbol> =
        buildList { scope(context?.owner)?.processFunctionsByName(callableId.callableName) { add(it) } }
}
