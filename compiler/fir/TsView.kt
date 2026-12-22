@file:OptIn(org.jetbrains.kotlin.fir.extensions.FirExtensionApiInternals::class,
    org.jetbrains.kotlin.fir.scopes.DelicateScopeAPI::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)
package dev.kjs.query

import org.jetbrains.kotlin.GeneratedDeclarationKey
import org.jetbrains.kotlin.descriptors.Modality
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.declarations.getStringArgument
import org.jetbrains.kotlin.fir.declarations.FirDeclarationOrigin
import org.jetbrains.kotlin.fir.plugin.createMemberFunction
import java.util.concurrent.ConcurrentHashMap
import org.jetbrains.kotlin.fir.expressions.FirAnnotation
import org.jetbrains.kotlin.fir.expressions.FirAnnotationCall
import org.jetbrains.kotlin.fir.expressions.FirLiteralExpression
import org.jetbrains.kotlin.fir.expressions.UnresolvedExpressionTypeAccess
import org.jetbrains.kotlin.fir.expressions.builder.buildAnnotation
import org.jetbrains.kotlin.fir.expressions.builder.buildAnnotationArgumentMapping
import org.jetbrains.kotlin.fir.expressions.builder.buildLiteralExpression
import org.jetbrains.kotlin.fir.extensions.*
import org.jetbrains.kotlin.fir.plugin.createMemberProperty
import org.jetbrains.kotlin.fir.resolve.ScopeSession
import org.jetbrains.kotlin.fir.resolve.ScopeSessionKey
import org.jetbrains.kotlin.fir.resolve.providers.symbolProvider
import org.jetbrains.kotlin.fir.scopes.FirDelegatingTypeScope
import org.jetbrains.kotlin.fir.scopes.FirTypeScope
import org.jetbrains.kotlin.fir.symbols.impl.*
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.types.builder.buildResolvedTypeRef
import org.jetbrains.kotlin.name.*
import org.jetbrains.kotlin.types.ConstantValueKind
import org.jetbrains.kotlin.types.model.KotlinTypeMarker

private val annotationId = ClassId.topLevel(FqName("dev.kjs.JsView"))
private val valueName = Name.identifier("value")
private val noDefinitions = TypePlan(emptyMap(),emptyMap())

// Keep the row in its original projection table, including deferred members,
// literal unions, JS setter types and witnesses for further generic calls.
// Neither the table nor the attribute keeps FIR symbols or PSI objects.
internal data class TsView(val id: String, val registry: TypeProjection) : ConeAttribute<TsView>() {
    override val key get() = TsView::class
    override val implementsEquality get() = true
    override val keepInInferredDeclarationType get() = true
    private val reference get() = TsType("shape",id)

    override fun union(other: TsView?): TsView? {
        if (other == null || this == other) return other
        if (registry !== other.registry && !registry.contains(other.id)) return null
        return try {
            val result = registry.project(union(listOf(reference,other.reference)))
            if (result.kind == "shape") TsView(result.text,registry) else null
        } catch (_: NoRule) { null }
    }

    override fun intersect(other: TsView?) = when {
        other == null || other == this -> this
        isSubtypeOf(other) -> this
        other.isSubtypeOf(this) -> other
        else -> null
    }

    override fun add(other: TsView?) = other ?: this
    override fun isSubtypeOf(other: TsView?): Boolean {
        if (other == null || other == this) return true
        if (!registry.contains(other.id)) return false
        // A potential subtype query must never initiate a TS query.
        val ops = TypeOperations(noDefinitions,registry.rows)
        return try {
            if (!ops.assignable(reference,other.reference)) return false
            val source = registry.rows[id] ?: return false
            val target = registry.rows[other.id] ?: return false
            target.parts.all { required ->
                val actual = source.parts.firstOrNull { it.text == required.text }
                when {
                    actual == null -> required.optional
                    !required.writable -> true
                    else -> actual.writable && ops.assignable(required.writeType(),actual.writeType())
                }
            }
        } catch (_: NoRule) { false }
    }
    override fun toString() = registry.rows[id]?.describe() ?: "TS object"
    override fun renderForReadability() = toString()
}

internal fun ConeKotlinType.viewKey(): String? {
    attributes[TsView::class]?.let { return it.id }
    val id = classId ?: return null
    if (id.packageFqName.asString() == LEGACY_PROJECTIONS) return id.shortClassName.asString()
    if (id != inferId) return null
    // IDEA library sessions may retain only the binary type annotation.
    for (annotation in customAnnotations) {
        val owner = (annotation.annotationTypeRef as? FirResolvedTypeRef)?.coneType?.classId ?: continue
        if (owner != annotationId) continue
        val value = annotation.argumentMapping.mapping[valueName] as? FirLiteralExpression ?: continue
        return (value.value as? String)?.takeIf(rowKey::matches)
    }
    return null
}

internal class JsTypeAttributes(session: FirSession, private val registrar: QueryRegistrar) : FirTypeAttributeExtension(session) {
    @OptIn(UnresolvedExpressionTypeAccess::class)
    override fun extractAttributeFromAnnotation(annotation: FirAnnotation): ConeAttribute<*>? {
        val id = (annotation.annotationTypeRef as? FirResolvedTypeRef)?.coneType?.classId ?: return null
        if (id != annotationId) return null
        val literal = (annotation as? FirAnnotationCall)?.argumentList?.arguments?.singleOrNull() as? FirLiteralExpression
        if (literal?.value is String && literal.coneTypeOrNull == null)
            literal.replaceConeTypeOrNull(session.builtinTypes.stringType.coneType)
        val text = with(session) { annotation.getStringArgument(valueName) } ?: return null
        val client = registrar.client(session) ?: return null
        if (rowKey.matches(text)) return TsView(text,client.projection)
        val result = client.resolve(TypeCall(Binding("view","(): $text"), emptyList())) as? Outcome.Resolved ?: return null
        return if (result.type.kind == "shape") TsView(result.type.text,client.projection) else null
    }

    override fun convertAttributeToAnnotation(attribute: ConeAttribute<*>): FirAnnotation? {
        if (attribute !is TsView) return null
        return buildAnnotation {
            annotationTypeRef = buildResolvedTypeRef { coneType = annotationId.constructClassLikeType(emptyArray(),false) }
            argumentMapping = buildAnnotationArgumentMapping {
                mapping[valueName] = buildLiteralExpression(null,ConstantValueKind.String,attribute.id,null,true)
            }
        }
    }
}

fun subtyping(original: Boolean?, sub: KotlinTypeMarker, sup: KotlinTypeMarker): Boolean? {
    if (original != null || sub !is ConeClassLikeType || sup !is ConeClassLikeType) return original
    if (sup.classId != inferId || sub.classId != inferId) return null
    val target = sup.attributes[TsView::class] ?: return null
    val actual = sub.attributes[TsView::class] ?: sub.viewKey()?.let { TsView(it,target.registry) } ?: return false
    // A veto preserves K2's own nullability checks and constraint solver.
    return if (actual.isSubtypeOf(target)) null else false
}

fun nullableUnion(original: List<ConeAttribute<*>>, types: List<KotlinTypeMarker>): List<ConeAttribute<*>> {
    if (original.any { it is TsView }) return original
    var bottom = false
    var result: TsView? = null
    for (marker in types) {
        val type = marker as? ConeClassLikeType ?: return original
        if (type.classId == StandardClassIds.Nothing) {
            bottom = true
            continue
        }
        if (type.classId != inferId) return original
        val v = type.attributes[TsView::class] ?: return original
        result = if (result == null) v else result.union(v) ?: return original
    }
    return if (bottom && result != null) original + result else original
}

private data class MemberKey(val id: String) : GeneratedDeclarationKey()
internal fun FirCallableSymbol<*>.rowKeyOrNull(): String? {
    val cls = callableId?.classId ?: return null
    if (cls.packageFqName.asString() == LEGACY_PROJECTIONS) return cls.shortClassName.asString()
    if (cls != inferId) return null
    return ((fir.origin as? FirDeclarationOrigin.Plugin)?.key as? MemberKey)?.id
}

private object ScopeKey : ScopeSessionKey<Pair<FirTypeScope,TsView>,RowScope>()
private class RowScope(private val base: FirTypeScope, session: FirSession, val view: TsView) : FirDelegatingTypeScope(base) {
    private val owner by lazy { session.symbolProvider.getClassLikeSymbolByClassId(inferId) as FirRegularClassSymbol }
    private val types = session.tsTypes()
    private val registry = view.registry
    private val fields by lazy { registry.row(view.id).parts.associateBy { Name.identifier(it.text) } }
    private val props = ConcurrentHashMap<Name,FirPropertySymbol>()
    private val functions = ConcurrentHashMap<Pair<Name,Int>,FirNamedFunctionSymbol>()
    private val key = MemberKey(view.id)
    override fun getCallableNames() = base.getCallableNames() + fields.keys
    override fun mayContainName(name: Name) = name in fields || base.mayContainName(name)
    private fun member(name: Name): TsType? {
        val f = fields[name] ?: return null
        return if (f.kind == "pending") registry.member(view.id,f.text) else f
    }

    override fun processPropertiesByName(name: Name, processor: (FirVariableSymbol<*>) -> Unit) {
        val f = member(name) ?: return base.processPropertiesByName(name,processor)
        if (f.kind == "operator" || f.kind == "remoteMethod") return
        processor(props.computeIfAbsent(name) {
            with(types) {
                createMemberProperty(owner,key,name,type(f.readType(),registry),
                    isVal = !f.writable,hasBackingField = false) {
                    modality = Modality.ABSTRACT
                    status { isExternal = true }
                }.symbol
            }
        })
    }

    override fun processFunctionsByName(name: Name, processor: (FirNamedFunctionSymbol) -> Unit) {
        val method = member(name) ?: return base.processFunctionsByName(name,processor)
        if (method.kind != "operator" && method.kind != "remoteMethod") return
        val typed = method.kind == "operator"
        val signature = method[0]
        val arities = if (typed) signature.arities() else signature.text.toInt().let { it..it }
        for (count in arities) processor(functions.computeIfAbsent(name to count) {
            with(types) {
                val any = session.builtinTypes.nullableAnyType.coneType
                val result = if (typed) type(signature.parts.last(),registry) else any
                createMemberFunction(owner,key,name,result) {
                    modality = Modality.ABSTRACT
                    status { isExternal = true; isOperator = typed }
                    if (count < 0) valueParameter(Name.identifier("args"),
                        arrayId.constructClassLikeType(arrayOf(ConeKotlinTypeProjectionOut(any)), false), isVararg = true)
                    else repeat(count) { i ->
                        val t = if (typed) type(signature[i],registry) else any
                        val rest = typed && signature.text=="rest" && i==count-1
                        val parameterType = if (rest)
                            arrayId.constructClassLikeType(arrayOf(ConeKotlinTypeProjectionOut(t)),false) else t
                        valueParameter(Name.identifier("p" + i),parameterType,isVararg=rest)
                    }
                }.symbol
            }
        })
    }
    override fun withReplacedSessionOrNull(newSession: FirSession, newScopeSession: ScopeSession): FirDelegatingTypeScope? = null
}

fun members(base: FirTypeScope?, type: ConeClassLikeType, session: FirSession, scopes: ScopeSession): FirTypeScope? {
    if (base == null || type.classId != inferId) return base
    val view = type.attributes[TsView::class] ?: run {
        val key = type.viewKey() ?: return base
        TsView(key,session.tsTypes().projection ?: return base)
    }
    return scopes.getOrBuild(base to view,ScopeKey) { RowScope(base,session,view) }
}
