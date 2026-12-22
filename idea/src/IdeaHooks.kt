package dev.kjs.query

import java.lang.invoke.MethodHandle
import java.lang.invoke.MethodHandles
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicLong
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.resolve.ScopeSession
import org.jetbrains.kotlin.fir.scopes.FirTypeScope
import org.jetbrains.kotlin.fir.types.ConeAttribute
import org.jetbrains.kotlin.fir.types.ConeClassLikeType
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

    fun check_subtyping(original: Boolean?, sub: KotlinTypeMarker, sup: KotlinTypeMarker): Boolean? {
        val result = subtyping(original,sub,sup)
        if (test && result == false && original == null) rejected.incrementAndGet()
        return result
    }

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
