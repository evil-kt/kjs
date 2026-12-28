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
internal class DslScope(val spec: TsType) {
    val id = ClassId.topLevel(FqName(spec.text))
    val carrier = ClassId.topLevel(FqName(spec[0].text))
    val variables = spec[1].parts.map { it.text }
    val value = spec[2].text.takeIf { it.isNotEmpty() }
    val returnsSelf = spec[2].parts.mapTo(mutableSetOf()) { Name.identifier(it.text) }
    val members = spec.parts.drop(3).associateBy { Name.identifier(it.text) }
}

internal class DslDeclarations(session: FirSession, private val registrar: QueryRegistrar):
    FirDeclarationGenerationExtension(session) {
    private val client get() = registrar.client(session)
    private val scopes get() = client?.dslScopes.orEmpty()

    override fun getTopLevelClassIds(): Set<ClassId> = scopes.keys
    override fun hasPackage(packageFqName: FqName) = scopes.keys.any { it.packageFqName==packageFqName }

    override fun generateTopLevelClassLikeDeclaration(classId: ClassId): FirRegularClassSymbol? {
        val scope = scopes[classId] ?: return null
        val kind = if (scope.value==null) ClassKind.CLASS else ClassKind.OBJECT
        return createTopLevelClass(classId,DslKey,kind) {
            modality = if(kind==ClassKind.OBJECT) Modality.FINAL else Modality.ABSTRACT
            status { isExternal=true }
            for (name in scope.variables) typeParameter(Name.identifier(name))
            superType(scope.carrier.constructClassLikeType(emptyArray(),false))
        }.symbol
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
            isVal=true,hasBackingField=false) { status { isExternal=true } }.symbol)
    }

    override fun generateFunctions(callableId:CallableId,context:DeclarationGenerationContext.Member?):List<FirNamedFunctionSymbol> {
        val owner=context?.owner as? FirRegularClassSymbol ?: return emptyList()
        val scope=scopes[owner.classId] ?: return emptyList()
        val fn=scope.members[callableId.callableName]?.takeIf { it.kind=="method" } ?: return emptyList()
        return listOf(createMemberFunction(owner,DslKey,callableId.callableName,resolve(scope,owner,fn[1])) {
            status { isExternal=true }
            for(param in fn.parts.drop(2)) valueParameter(Name.identifier(param.text),resolve(scope,owner,param.only))
        }.symbol)
    }
}
