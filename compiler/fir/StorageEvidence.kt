@file:OptIn(org.jetbrains.kotlin.fir.expressions.UnresolvedExpressionTypeAccess::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)
package dev.kjs.query

import org.jetbrains.kotlin.KtRealSourceElementKind
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.references.FirNamedReferenceWithCandidateBase
import org.jetbrains.kotlin.fir.symbols.impl.FirNamedFunctionSymbol
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.types.builder.buildResolvedTypeRef
import org.jetbrains.kotlin.name.StandardClassIds

private val factories = setOf("mutableMapOf","mapOf","hashMapOf","linkedMapOf",
    "mutableSetOf","setOf","hashSetOf","linkedSetOf")

// A postponed Pair argument or a null branch can erase @JsNativeStorage.
// Keep the original Kotlin types, projections and nullability. Require
// evidence from every non-bottom value before restoring a storage guarantee.
private class StorageEvidence(val session: FirSession) {
    private var budget = 128

    private fun merge(target: ConeKotlinType, values: List<ConeKotlinType>): ConeKotlinType {
        if (values.isEmpty() || values.any { it.nativeCollectionName(session)==null }) return target
        var result = target
        if (target.isStorageInterface() && !target.hasNativeStorage())
            result = target.withAttributes(target.attributes.add(NativeStorage))
        if (target.typeArguments.isEmpty() || values.any { it.typeArguments.size!=target.typeArguments.size }) return result
        val args=target.typeArguments.mapIndexed { i,arg ->
            if (arg !is ConeKotlinType || !arg.isStorageInterface()) return@mapIndexed arg
            val children=values.mapNotNull { it.typeArguments[i].type }
            if (children.size==values.size) merge(arg,children) else arg
        }
        return if (args.indices.all { args[it]===target.typeArguments[it] }) result else result.withArguments(args.toTypedArray())
    }

    private fun proven(target: ConeKotlinType, expressions: List<FirExpression>): ConeKotlinType {
        val sources=expressions.map { e ->
            val type=e.coneTypeOrNull ?: return target
            refine(e) ?: type
        }.filterNot { it.classId==StandardClassIds.Nothing }
        return merge(target,sources)
    }

    fun refine(value: FirExpression): ConeKotlinType? {
        val type=value.coneTypeOrNull as? ConeClassLikeType ?: return null
        if (--budget<0 || (!type.isStorageInterface() && type.nativeCollectionName(session)==null)) return null
        val restored=when(value) {
            is FirWhenExpression -> proven(type,value.branches.map {
                it.result.statements.lastOrNull() as? FirExpression ?: return null
            })
            is FirCheckNotNullCall -> proven(type,value.argumentList.arguments)
            is FirSmartCastExpression -> proven(type,listOf(value.originalExpression))
            is FirPropertyAccessExpression -> {
                val p=value.propertySymbol()?.fir ?: return null
                if (!p.isVal || !p.isLocal || p.returnTypeRef.source?.kind==KtRealSourceElementKind) return null
                proven(type,listOf(p.initializer ?: return null))
            }
            is FirFunctionCall -> factory(value,type)
            else -> null
        }
        return restored?.takeUnless { it===type }
    }

    private fun factory(call:FirFunctionCall, type:ConeClassLikeType):ConeKotlinType? {
        if (call.typeArguments.any { it.source?.kind==KtRealSourceElementKind }) return null
        val symbol=when(val ref=call.calleeReference) {
            is FirResolvedNamedReference -> ref.resolvedSymbol
            is FirNamedReferenceWithCandidateBase -> ref.candidateSymbol
            else -> null
        } as? FirNamedFunctionSymbol ?: return null
        val args=call.argumentList.arguments
        if (symbol.callableId.packageName.asString()!="kotlin.collections" || symbol.name.asString() !in factories) {
            // Only a directly returned parameter is an identity proof. A
            // generic signature alone can also return unrelated storage.
            val parameter=symbol.valueParameterSymbols.singleOrNull() ?: return null
            if (!symbol.fir.origin.fromSource || args.size!=1 || symbol.typeParameterSymbols.size!=1) return null
            val result=(symbol.fir.body?.statements?.singleOrNull() as? FirReturnExpression)?.result
            val returned=(result as? FirPropertyAccessExpression)?.calleeReference as? FirResolvedNamedReference
            return if (returned?.resolvedSymbol===parameter) proven(type,args) else null
        }
        if (type.nativeCollectionName(session)==null) return null
        val items=(args.singleOrNull() as? FirVarargArgumentsExpression)?.arguments ?: args
        if (items.isEmpty() || items.any { it is FirSpreadArgumentExpression }) return null
        val slots=when(type.typeArguments.size) {
            2 -> {
                val pairs=items.map { it.pairElements()?.takeIf { pair->pair.size==2 } ?: return null }
                listOf(pairs.map { it[0] },pairs.map { it[1] })
            }
            1 -> listOf(items)
            else -> return null
        }
        val refined=type.typeArguments.mapIndexed { i,arg ->
            if (arg is ConeKotlinType && arg.isStorageInterface()) proven(arg,slots[i]) else arg
        }
        return if (refined.indices.all { refined[it]===type.typeArguments[it] }) null
            else type.withArguments(refined.toTypedArray())
    }
}

internal fun FirExpression.storageEvidence(session:FirSession):ConeKotlinType? {
    val type=coneTypeOrNull ?: return null
    if (type.typeArguments.isEmpty()) return null
    return StorageEvidence(session).refine(this)
}

// Preserve proven storage before FIR2IR discards the expression bodies.
internal fun retainStorage(declaration:FirDeclaration) {
    if (declaration is FirRegularClass) {
        declaration.declarations.forEach(::retainStorage)
        return
    }
    if (declaration !is FirCallableDeclaration || !declaration.origin.fromSource) return
    val ref=declaration.returnTypeRef as? FirResolvedTypeRef ?: return
    if (ref.source?.kind==KtRealSourceElementKind || ref.coneType.typeArguments.isEmpty()) return
    val value=when(declaration) {
        is FirProperty -> declaration.initializer?.takeIf { declaration.isVal }
        is FirNamedFunction -> (declaration.body?.statements?.singleOrNull() as? FirReturnExpression)?.result
        else -> null
    } ?: return
    val type=value.storageEvidence(declaration.moduleData.session) ?: return
    if (type.classId==ref.coneType.classId)
        declaration.replaceReturnTypeRef(buildResolvedTypeRef { source=ref.source; coneType=type })
}
