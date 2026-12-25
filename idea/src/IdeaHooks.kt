package dev.kjs.query

import java.lang.invoke.MethodHandle
import java.lang.invoke.MethodHandles
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicLong
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.diagnostics.ConeDiagnostic
import org.jetbrains.kotlin.fir.symbols.impl.FirClassLikeSymbol
import org.jetbrains.kotlin.fir.symbols.FirBasedSymbol
import org.jetbrains.kotlin.fir.analysis.checkers.context.CheckerContext
import org.jetbrains.kotlin.fir.expressions.FirTypeOperatorCall
import org.jetbrains.kotlin.fir.resolve.ScopeSession
import org.jetbrains.kotlin.fir.scopes.FirTypeScope
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.types.TypeCheckerState
import org.jetbrains.kotlin.types.model.KotlinTypeMarker

// K2 lives in the parent Kotlin plugin loader. The plugin owns the strong
// references. Only weak references to the handles are visible from K2.
internal object IdeaHooks {
    private val handles = mutableListOf<MethodHandle>()
    private val rejected = AtomicLong()
    private val wrapped = AtomicLong()
    private val restored = AtomicLong()

    private val test = java.lang.Boolean.getBoolean("idea.is.integration.test")

    @Synchronized fun install(): Boolean {
        if (handles.isNotEmpty()) return true
        val lookup = MethodHandles.lookup()
        val bind = mapOf(
            "subtyping" to "org.jetbrains.kotlin.types.TypeCheckerState",
            "dualDeclaration" to "org.jetbrains.kotlin.fir.resolve.ScopeUtilsKt",
            "namedDiagnostic" to "org.jetbrains.kotlin.fir.resolve.ScopeUtilsKt",
            "diagnosticPath" to "org.jetbrains.kotlin.diagnostics.AbstractKtDiagnosticWithParametersRenderer",
            "typeDefaults" to "org.jetbrains.kotlin.fir.resolve.ScopeUtilsKt",
            "expandAlias" to "org.jetbrains.kotlin.fir.resolve.ScopeUtilsKt",
            "classTest" to "org.jetbrains.kotlin.fir.resolve.ScopeUtilsKt",
            "members" to "org.jetbrains.kotlin.fir.resolve.ScopeUtilsKt",
            "nullableUnion" to "org.jetbrains.kotlin.fir.resolve.ScopeUtilsKt"
        ).map { (name, owner) ->
            val cls = Class.forName(owner, true, javaClass.classLoader)
            val field = try { cls.getField("kjs_$name") } catch (_: NoSuchFieldException) { return false }
            val method = javaClass.declaredMethods.single { it.name == "check_$name" }
            field to lookup.unreflect(method).bindTo(this)
        }
        for ((field,handle) in bind) {
            handles.add(handle)
            field.set(null,WeakReference(handle))
        }
        if (test) println("[kjs] installed K2 callbacks in sandbox")
        return true
    }

    fun check_subtyping(original: Boolean?, state: TypeCheckerState, sub: KotlinTypeMarker, sup: KotlinTypeMarker): Boolean? {
        val result = subtyping(original,state,sub,sup)
        if (test && result == false && original == null) rejected.incrementAndGet()
        return result
    }

    fun check_namedDiagnostic(builder:StringBuilder, type:ConeSimpleKotlinType, marker:String) =
        namedDiagnostic(builder,type,marker)

    fun check_diagnosticPath(message:String, diagnostic:org.jetbrains.kotlin.diagnostics.KtDiagnostic) =
        diagnosticPath(message,diagnostic)

    fun check_expandAlias(expanded: ConeKotlinType, input: ConeKotlinType, symbol: FirBasedSymbol<*>?) =
        expandAlias(expanded,input,symbol)

    fun check_typeDefaults(error: ConeDiagnostic?, args: MutableList<ConeTypeProjection>,
                           alias: FirClassLikeSymbol<*>, path: List<FirQualifierPart>): ConeDiagnostic? =
        typeDefaults(error,args,alias,path)

    fun check_dualDeclaration(a: FirBasedSymbol<*>, b: FirBasedSymbol<*>): Boolean = dualDeclaration(a,b)

    fun check_classTest(context: CheckerContext, expression: FirTypeOperatorCall): Boolean =
        classTest(context,expression)

    fun check_members(base: FirTypeScope?, type: ConeClassLikeType, session: FirSession, scopes: ScopeSession): FirTypeScope? {
        val result = members(base,type,session,scopes)
        if (test && result !== base) wrapped.incrementAndGet()
        return result
    }

    fun check_nullableUnion(original: List<ConeAttribute<*>>, types: List<KotlinTypeMarker>): List<ConeAttribute<*>> {
        val result = nullableUnion(original,types)
        if (test && original !== result) restored.incrementAndGet()
        return result
    }

    fun verify() {
        println("[carrier] structural rejects=$rejected, member scopes=$wrapped, nullable unions=$restored")
        check(rejected.get() > 0 && wrapped.get() > 0 && restored.get() > 0)
    }
}
