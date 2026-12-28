@file:OptIn(org.jetbrains.kotlin.fir.extensions.ExperimentalTopLevelDeclarationsGenerationApi::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)

package dev.kjs.query

import org.jetbrains.kotlin.GeneratedDeclarationKey
import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.descriptors.Modality
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.extensions.*
import org.jetbrains.kotlin.fir.plugin.*
import org.jetbrains.kotlin.fir.symbols.impl.*
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.*

// Only this project's plugin can supply virtual scopes and adapter names.
// They never come from a producer's serialized call signatures.
internal object DslKey: GeneratedDeclarationKey()

// The CLI relocates slash-containing file packages for KLIB metadata.
// Keep the portable declaration untouched. The editor uses the original PSI
// package, the compiler must use the same relocation as its import phase.
internal fun dslName(name:String):FqName {
    if ('/' !in name) return FqName(name)
    val route=Inference.paths.entries.filter { name.startsWith(it.key+".") }.maxByOrNull { it.key.length }
    return FqName(if (route==null) name else route.value+name.removePrefix(route.key))
}
internal class DslScope(val spec: TsType) {
    val id = if (spec[1].text.isEmpty()) ClassId.topLevel(dslName(spec.text)) else {
        val relative = spec[1].text+"."+spec.text.substringAfterLast('.')
        ClassId(dslName(spec.text).asString().removeSuffix(".$relative").let(::FqName),FqName(relative),false)
    }
    val carrier = ClassId.topLevel(FqName(spec[0].text))
    val variables = spec[1].parts.map { it.text }
    val value = spec[2].text.takeIf { it.isNotEmpty() }?.let { dslName(it).asString() }
    val returnsSelf = spec[2].parts.mapTo(mutableSetOf()) { Name.identifier(it.text) }
    val members = spec.parts.drop(3).associateBy { Name.identifier(it.text) }
}

internal class DslDeclarations(session: FirSession, private val registrar: QueryRegistrar):
    FirDeclarationGenerationExtension(session) {
    private val client get() = registrar.client(session)
    private val scopes get() = client?.dslScopes.orEmpty()

    override fun getTopLevelClassIds(): Set<ClassId> = scopes.keys.filterTo(mutableSetOf()) { !it.isNestedClass }
    override fun getNestedClassifiersNames(classSymbol:FirClassSymbol<*>,context:DeclarationGenerationContext.Nested) =
        scopes.keys.filter { it.outerClassId==classSymbol.classId }.mapTo(mutableSetOf()) { it.shortClassName }
    override fun hasPackage(packageFqName: FqName) = scopes.keys.any { it.packageFqName==packageFqName }

    override fun generateTopLevelClassLikeDeclaration(classId: ClassId): FirRegularClassSymbol? {
        val scope = scopes[classId] ?: return null
        if (classId.isNestedClass) return null
        val kind = if (scope.value==null) ClassKind.CLASS else ClassKind.OBJECT
        return createTopLevelClass(classId,DslKey,kind) { configure(scope,kind) }.symbol
    }
    override fun generateNestedClassLikeDeclaration(owner:FirClassSymbol<*>,name:Name,
        context:DeclarationGenerationContext.Nested):FirRegularClassSymbol? {
        val scope=scopes[owner.classId.createNestedClassId(name)] ?: return null
        return createNestedClass(owner,name,DslKey,ClassKind.CLASS) { configure(scope,ClassKind.CLASS) }.symbol
    }
    private fun ClassBuildingContext.configure(scope:DslScope,kind:ClassKind) {
        modality = if(kind==ClassKind.OBJECT) Modality.FINAL else Modality.ABSTRACT
        status { isExternal=true }
        for (p in scope.spec[1].parts) typeParameter(Name.identifier(p.text)) {
            p.parts.singleOrNull()?.let { bound(boundType(it)) }
        }
        superType(scope.carrier.constructClassLikeType(emptyArray(),false))
    }
    private fun boundType(t:TsType):ConeKotlinType {
        // In strict TS an empty record as a constraint excludes only null
        // and undefined. A synthetic jsinfer upper bound rejects Kotlin rows.
        if (t.kind=="record" && t.parts.isEmpty()) return session.builtinTypes.anyType.coneType
        val registry=checkNotNull(client).projection
        return session.tsTypes().bindingType(t,registry,session) { error("Unexpected free type variable $it in DSL bound") }
    }
    override fun getCallableNamesForClass(classSymbol:FirClassSymbol<*>,context:DeclarationGenerationContext.Member) =
        scopes[classSymbol.classId]?.members?.keys.orEmpty()

    private fun resolve(scope:DslScope, owner:FirRegularClassSymbol, type:TsType):ConeKotlinType =
        session.tsTypes().bindingType(type,checkNotNull(client).projection,session) { variable ->
            owner.typeParameterSymbols[scope.variables.indexOf(variable)].constructType(emptyArray(),false)
        }

    override fun generateProperties(callableId:CallableId,context:DeclarationGenerationContext.Member?):List<FirPropertySymbol> {
        val owner=context?.owner as? FirRegularClassSymbol ?: return emptyList()
        val scope=scopes[owner.classId] ?: return emptyList()
        val field=scope.members[callableId.callableName]?.takeIf { it.kind=="property" } ?: return emptyList()
        return listOf(createMemberProperty(owner,DslKey,callableId.callableName,resolve(scope,owner,field[1]),
            isVal=field.parts.none { it.kind=="setter" },hasBackingField=false) { status { isExternal=true } }.symbol)
    }

    override fun generateFunctions(callableId:CallableId,context:DeclarationGenerationContext.Member?):List<FirNamedFunctionSymbol> {
        val owner=context?.owner as? FirRegularClassSymbol ?: return emptyList()
        val scope=scopes[owner.classId] ?: return emptyList()
        val fn=scope.members[callableId.callableName]?.takeIf { it.kind=="method" } ?: return emptyList()
        val method=fn.parts.getOrNull(2)?.takeIf { it.kind=="generics" }?.parts.orEmpty()
        fun resolveMember(type:TsType,variables:List<org.jetbrains.kotlin.fir.declarations.FirTypeParameterRef>) =
            session.tsTypes().bindingType(type,checkNotNull(client).projection,session) { name ->
                val index=method.indexOfFirst { it.text==name }
                val symbol=if(index>=0) variables[index].symbol else owner.typeParameterSymbols[scope.variables.indexOf(name)]
                symbol.constructType(emptyArray(),false)
            }
        return listOf(createMemberFunction(owner,DslKey,callableId.callableName,{ resolveMember(fn[1],it) }) {
            status { isExternal=true }
            for (p in method) typeParameter(Name.identifier(p.text)) {
                p.parts.singleOrNull()?.let { bound(boundType(it)) }
            }
            for(param in fn.parts.drop(2)) if (param.kind=="required")
                valueParameter(Name.identifier(param.text),{ resolveMember(param.only,it) })
        }.symbol)
    }
}
