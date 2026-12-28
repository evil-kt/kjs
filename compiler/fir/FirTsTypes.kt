package dev.kjs.query

import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.symbols.impl.FirRegularClassSymbol
import org.jetbrains.kotlin.fir.extensions.FirDeclarationGenerationExtension
import org.jetbrains.kotlin.fir.extensions.extensionService
import org.jetbrains.kotlin.fir.extensions.declarationGenerators
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.*

// Read-only support for class-backed dependencies produced before the migration.
internal const val LEGACY_PROJECTIONS = "dev.kjs.projections"
internal val arrayId = ClassId.topLevel(FqName("kotlin.Array"))

// Preserve the origin of an inferred JS T[] without changing its Kotlin
// surface. A merge with a fixed-length array loses the resize capability.
internal object JsResizable : ConeAttribute<JsResizable>() {
    override val key get() = JsResizable::class
    override val keepInInferredDeclarationType get() = true
    override val implementsEquality get() = true
    override fun union(other: JsResizable?) = other
    override fun intersect(other: JsResizable?) = this
    override fun add(other: JsResizable?) = this
    override fun isSubtypeOf(other: JsResizable?) = true
    override fun toString() = "JS mutable array"
}

// Kotlin's T? is the readable view of both null and undefined. Preserve which
// values actually crossed the JS boundary on inferred val types and callbacks.
internal data class JsUndefined(val alsoNull: Boolean) : ConeAttribute<JsUndefined>() {
    override val key get() = JsUndefined::class
    override val keepInInferredDeclarationType get() = true
    override fun union(other: JsUndefined?) = JsUndefined(alsoNull || other?.alsoNull != false)
    override fun intersect(other: JsUndefined?) = other?.let { JsUndefined(alsoNull && it.alsoNull) }
    override fun add(other: JsUndefined?) = other ?: this
    override fun isSubtypeOf(other: JsUndefined?) = true
    override fun toString() = if (alsoNull) "JS null or undefined" else "JS undefined"
}

private fun ConeKotlinType.undefined(alsoNull: Boolean) = withAttributes(attributes.add(JsUndefined(alsoNull)))

internal fun ConeKotlinType.nullableView(tag: String, session: FirSession): ConeKotlinType =
    withNullability(true,session.typeContext).let {
        if (tag.isEmpty()) it else it.undefined(tag == "both")
    }

// An intersection can mark an array without changing its element type. This
// affects overload selection after storing the array in a Kotlin variable.
// Literal initializers, in contrast, only apply to the direct expression.
internal data class JsEvidence(val metadata: TsType) : ConeAttribute<JsEvidence>() {
    override val key get() = JsEvidence::class
    override val keepInInferredDeclarationType get() = metadata.kind == "evidence"
    override fun union(other: JsEvidence?) = takeIf { it == other }
    override fun intersect(other: JsEvidence?) = takeIf { other == null || it == other }
    override fun add(other: JsEvidence?) = other ?: this
    override fun isSubtypeOf(other: JsEvidence?) = true
    override fun toString() = if (metadata.kind == "record") "JS initializer" else "JS array"
}

internal fun FirSession.tsTypesOrNull() = extensionService.declarationGenerators.filterIsInstance<FirTsTypes>().singleOrNull()
internal fun FirSession.tsTypes() = extensionService.declarationGenerators.filterIsInstance<FirTsTypes>().single()

// One classifier, with the immutable identity of a row from this environment.
// Fields and methods are created only when the receiver scope is queried.
internal class FirTsTypes(session: FirSession, private val registrar: QueryRegistrar) : FirDeclarationGenerationExtension(session) {
    val projection get() = registrar.client(session)?.projection
    fun nestedDslId(name: String) = registrar.client(session)?.nestedDslIds?.get(name)
    private val binaryLibrary by lazy { binaryClass("ArrayBuffer",session) != null }

    // ES types exist in Node too, but their Kotlin declarations are supplied
    // by kotlin-dom-api-compat. Never silently add DOM to a Node environment.
    fun missingBinary(result: TsType, registry: TypeProjection): String? {
        if (binaryLibrary) return null
        val seen = mutableSetOf<String>()
        fun find(t: TsType): String? = when {
            t.kind == "binary" -> t.text
            t.kind == "shape" && t.text.startsWith("row_") && seen.add(t.text) && registry.contains(t.text) ->
                find(registry.row(t.text))
            else -> t.parts.firstNotNullOfOrNull(::find)
        }
        return find(result)
    }
    private val views by lazy { EditorViews(session) }

    fun restore(ref: FirTypeRef): ConeKotlinType? {
        val t = (ref as? FirResolvedTypeRef)?.coneType as? ConeClassLikeType ?: return null
        if (t.classId != inferId) return null
        val key = t.viewKey() ?: return null
        val registry = projection ?: return null
        val restored=type(TsType("shape",key),registry)
        return if (t.isMarkedNullable) restored.withNullability(true,session.typeContext) else restored
    }

    fun type(t: TsType, registry: TypeProjection, owner:FirRegularClassSymbol?=null): ConeKotlinType = when (t.kind) {
        "string" -> session.builtinTypes.stringType.coneType
        "binary" -> binaryClass(t.text,session)?.constructClassLikeType(emptyArray(),false)
            ?: session.builtinTypes.nullableAnyType.coneType
        "boolean" -> session.builtinTypes.booleanType.coneType
        "number" -> session.builtinTypes.doubleType.coneType
        "int" -> session.builtinTypes.intType.coneType
        "void" -> session.builtinTypes.unitType.coneType
        "callable" -> ClassId.topLevel(FqName("kotlin.Function"))
            .constructClassLikeType(arrayOf(ConeStarProjection),false)
        "unknown" -> session.builtinTypes.nullableAnyType.coneType
        "never" -> session.builtinTypes.nothingType.coneType
        "undefined" -> session.builtinTypes.nullableNothingType.coneType.undefined(false)
        "null" -> session.builtinTypes.nullableNothingType.coneType
        "dynamic" -> ConeDynamicType.create(session)
        "promise","promiseLike","asyncIterable","iterable","iterator","iterableIterator" -> t.containerClass().constructClassLikeType(arrayOf(type(t.only,registry,owner)),false)
        "jsMap","readonlyMap","jsSet","readonlySet" -> t.collectionType { type(it,registry,owner) }
        "array", "readonlyArray" -> {
            val item = type(t[0],registry,owner)
            val arg = if (t.kind == "readonlyArray" && !t.fixedArray) ConeKotlinTypeProjectionOut(item) else item
            val container = when (t.text) {
                "ArrayList" -> ClassId.topLevel(FqName("kotlin.collections.ArrayList"))
                "JsArray","JsReadonlyArray" -> ClassId.topLevel(FqName("kotlin.js.collections."+t.text))
                else -> arrayId
            }
            var array: ConeKotlinType = container.constructClassLikeType(arrayOf(arg),false)
            if (container==arrayId && t.kind=="array") array = array.withAttributes(array.attributes.add(JsResizable))
            t.evidence?.let { array.withAttributes(array.attributes.add(JsEvidence(it))) } ?: array
        }
        "nullable" -> type(t.only, registry,owner).nullableView(t.text, session)
        "function" -> ClassId.topLevel(FqName("kotlin.Function" + (t.parts.size - 1)))
            .constructClassLikeType(t.parts.map { type(it, registry,owner) }.toTypedArray(), false)
        "externalType" -> {
            val id = ClassId.topLevel(FqName(t[1].text))
            val applied = id.constructClassLikeType(t.parts.drop(2).map { type(it,registry,owner) }.toTypedArray(),false)
            // Re-check the declaration before restoring a nominal Kotlin
            // receiver from a portable row. A structural match is insufficient.
            val relation = applied.nativeType(session)
            require(relation != null && relation.application(t.parts.drop(2)) == t) {
                "Missing or incompatible @JsType declaration for ${t[1].text}"
            }
            applied
        }
        "kotlin" -> if (owner!=null && t.text.startsWith("dev.kjs.editor.param.T"))
            owner.typeParameterSymbols[t.text.substringAfterLast('T').toInt()].constructType(emptyArray(),false)
            else ClassId.topLevel(FqName(t.text)).constructClassLikeType(emptyArray(),false)
        "shape" -> {
            val view=TsView(t.text,registry)
            val base = views(view,owner)
            val attrs = base.attributes.add(view)
            base.withAttributes(t.initializer?.let { attrs.add(JsEvidence(it)) } ?: attrs)
        }
        else -> error("Unexpected TS projection: " + t.kind)
    }
}

internal fun kotlinType(t: TsType): String = when (t.kind) {
    "promise","promiseLike","asyncIterable","iterable","iterator","iterableIterator" -> t.containerClass().asSingleFqName().asString()+"<"+kotlinType(t.only)+">"
    "string" -> "String"
    "boolean" -> "Boolean"
    "number" -> "Double"
    "int" -> "Int"
    "void" -> "Unit"
    "callable" -> "kotlin.Function<*>"
    "dynamic" -> "dynamic"
    "unknown" -> "Any?"
    "never" -> "Nothing"
    "binary" -> "org.khronos.webgl."+t.text
    "null" -> "Nothing?"
    "undefined" -> "@KjsUndefined Nothing?"
    "function" -> t.parts.dropLast(1).joinToString(", ", "((", ") -> ") { kotlinType(it) } + kotlinType(t.parts.last()) + ")"
    "array", "readonlyArray" -> "Array<" + (if (t.kind == "readonlyArray" && !t.fixedArray) "out " else "") + kotlinType(t[0]) + ">"
    "jsMap","readonlyMap","jsSet","readonlySet" -> t.parts.joinToString(", ",t.collectionClass()+"<",">") { kotlinType(it) }
    "nullable" -> {
        val marker = when (t.text) {
            "undefined" -> "@KjsUndefined "
            "both" -> "@KjsNullish "
            else -> ""
        }
        marker + kotlinType(t.only).let { if (it == "dynamic" || it.endsWith('?')) it else "$it?" }
    }
    "shape" -> t.text
    "externalType" -> t[1].text.split('.').joinToString(".") { "`$it`" } +
        if (t.parts.size==2) "" else t.parts.drop(2).joinToString(", ","<",">") { kotlinType(it) }
    "kotlin" -> t.text.split('.').joinToString(".") { "`$it`" }
    else -> error("Not a projection: " + t.kind)
}
