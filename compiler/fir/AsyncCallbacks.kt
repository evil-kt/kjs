@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.fir.expressions.UnresolvedExpressionTypeAccess::class)

package dev.kjs.query

import org.jetbrains.kotlin.fir.FirElement
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.diagnostics.KtDiagnosticFactory0
import org.jetbrains.kotlin.diagnostics.KtDiagnosticFactoryToRendererMap
import org.jetbrains.kotlin.diagnostics.Severity
import org.jetbrains.kotlin.diagnostics.SourceElementPositioningStrategies
import org.jetbrains.kotlin.diagnostics.rendering.BaseDiagnosticRendererFactory
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.declarations.impl.FirDeclarationStatusImpl
import org.jetbrains.kotlin.fir.declarations.impl.FirResolvedDeclarationStatusImpl
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.symbols.impl.FirCallableSymbol
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.types.builder.buildResolvedTypeRef
import org.jetbrains.kotlin.fir.visitors.FirVisitorVoid
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName

internal object AsyncDiagnostics : BaseDiagnosticRendererFactory() {
    val ignoredPromise = KtDiagnosticFactory0("KJS_IGNORED_PROMISE",Severity.WARNING,
        SourceElementPositioningStrategies.DEFAULT,KtExpression::class,this)
    override val MAP by KtDiagnosticFactoryToRendererMap("kjs") {
        it.put(ignoredPromise,"JS callback returns a Promise but its declared return type is void. " +
            "Handle rejection in the callback or verify that the host observes the Promise.")
    }
}

internal fun FirExpression.returnsPromise(): Boolean {
    val type = coneTypeOrNull ?: return false
    val name = type.classId?.asSingleFqName()?.asString() ?: return false
    if (suspendCallableName.matches(name)) return true
    if (!name.startsWith("kotlin.Function") && !referenceName.matches(name)) return false
    val id = type.typeArguments.lastOrNull()?.type?.classId
    if (id==promiseId || id==thenableId) return true
    // Pure void stubs accept Any?. The body still carries the precise
    // expression type, including when the lambda is not itself suspend.
    val fn = (this as? FirAnonymousFunctionExpression)?.anonymousFunction ?: return false
    val last = fn.body?.statements?.lastOrNull() as? FirExpression ?: return false
    val result = (last as? FirReturnExpression)?.result ?: last
    val returned = result.coneTypeOrNull?.classId
    return returned==promiseId || returned==thenableId
}

// Run after the postponed body has real resolved symbols, before expression
// checkers and FIR2IR. Ordinary calls and nested functions keep their own
// context. Never guess from the presence of "await" in the text.
internal fun FirAnonymousFunctionExpression.adaptJsLambda() {
    val fn = anonymousFunction
    val type = coneTypeOrNull ?: return
    if (!fn.isLambda || fn.status.isSuspend || type is ConeErrorType) return
    var needed = false
    fn.body?.accept(object: FirVisitorVoid() {
        override fun visitElement(element: FirElement) {
            if (needed || element is FirFunction || element is FirClass) return
            if (element is FirFunctionCall || element is FirPropertyAccessExpression) {
                val ref = (element as FirQualifiedAccessExpression).calleeReference as? FirResolvedNamedReference
                val symbol = ref?.resolvedSymbol as? FirCallableSymbol<*>
                if (symbol?.fir?.status?.isSuspend == true ||
                    symbol?.callableId?.asSingleFqName()?.asString()=="kotlin.coroutines.coroutineContext") needed=true
            }
            if (!needed) element.acceptChildren(this)
        }
        override fun visitAnonymousFunction(anonymousFunction: FirAnonymousFunction) {
            if (anonymousFunction.inlineStatus == InlineStatus.Inline && !anonymousFunction.status.isSuspend)
                anonymousFunction.body?.accept(this)
        }
    })
    if (!needed || type.typeArguments.isEmpty()) return
    val original = fn.status as? FirResolvedDeclarationStatus ?: return
    val next = FirResolvedDeclarationStatusImpl(original.visibility,original.modality,original.effectiveVisibility)
    if (original is FirDeclarationStatusImpl) for (modifier in FirDeclarationStatusImpl.Modifier.entries) {
        next[modifier] = original[modifier]
    }
    next.isSuspend = true
    val id = ClassId.topLevel(FqName("kotlin.coroutines.SuspendFunction"+(type.typeArguments.size-1)))
    fn.replaceStatus(next)
    fn.replaceTypeRef(buildResolvedTypeRef {
        coneType = id.constructClassLikeType(type.typeArguments,false,type.attributes)
    })
}

// JavaScript assimilates a returned Promise or thenable before the next
// callback runs. Work on Cone types directly to preserve T, TsView and the
// distinction between a nullable handle and a nullable resolution.
internal fun ConeKotlinType.flattenPromise(session: FirSession): ConeKotlinType {
    val id = classId
    if (id!=promiseId && id!=thenableId) return this
    var value = typeArguments.singleOrNull()?.type ?: return this
    var nullable = false
    var changed = false
    while (value.classId==promiseId || value.classId==thenableId) {
        nullable = nullable || value.isMarkedNullable
        value = value.typeArguments.singleOrNull()?.type ?: return this
        changed = true
    }
    if (!changed) return this
    if (nullable) value = value.withNullability(true,session.typeContext)
    return id.constructClassLikeType(arrayOf(value),isMarkedNullable,attributes)
}

// Kotlin/JS declares catch<S> as Promise<S>. The success path bypasses
// the handler entirely. Keep T for a rethrow, T? for a null recovery, and
// a safe common view when a recovery deliberately changes the value type.
internal fun FirFunctionCall.promiseResult(session: FirSession, recovery: Boolean): ConeKotlinType? {
    val result = coneTypeOrNull?.flattenPromise(session) ?: return null
    if (!recovery || result.classId!=promiseId) return result
    val source = (dispatchReceiver ?: explicitReceiver)?.coneTypeOrNull?.flattenPromise(session) ?: return result
    val success = source.typeArguments.singleOrNull()?.type ?: return result
    val fallback = result.typeArguments.singleOrNull()?.type ?: return result
    if (success==fallback || success.hasError() || fallback.hasError()) return result
    val item = session.typeContext.commonSuperTypeOrNull(listOf(success,fallback))
        ?: session.builtinTypes.nullableAnyType.coneType
    return promiseId.constructClassLikeType(arrayOf(item),result.isMarkedNullable,result.attributes)
}
