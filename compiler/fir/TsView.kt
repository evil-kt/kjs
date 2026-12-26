@file:OptIn(org.jetbrains.kotlin.fir.extensions.FirExtensionApiInternals::class,
    org.jetbrains.kotlin.fir.scopes.DelicateScopeAPI::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)
package dev.kjs.query

import org.jetbrains.kotlin.text
import org.jetbrains.kotlin.types.TypeCheckerState
import org.jetbrains.kotlin.GeneratedDeclarationKey
import org.jetbrains.kotlin.descriptors.Modality
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.diagnostics.ConeDiagnostic
import org.jetbrains.kotlin.fir.resolve.diagnostics.ConeWrongNumberOfTypeArgumentsError
import org.jetbrains.kotlin.fir.symbols.FirBasedSymbol
import org.jetbrains.kotlin.fir.analysis.checkers.context.CheckerContext
import org.jetbrains.kotlin.fir.expressions.FirOperation
import org.jetbrains.kotlin.fir.expressions.FirTypeOperatorCall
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

// Keep the row in its original projection table, including deferred members,
// literal unions, JS setter types and witnesses for further generic calls.
// Neither the table nor the attribute keeps FIR symbols or PSI objects.
internal data class TsView(val id: String, val registry: TypeProjection) : ConeAttribute<TsView>() {
    fun acceptsKotlin(type: ConeKotlinType, session: FirSession): Boolean? {
        if (!registry.named.knows(id)) return null
        val data = plainData(type,session) ?: return null
        if (registry.row(id).parts.isEmpty()) return null
        return try { TypeOperations(registry.plan,registry.rows).assignable(data,registry.argumentType(reference)) }
            catch (_: NoRule) { false }
    }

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
        val required = other.registry.invocation(other.id)
        if (required != null && registry.invocation(id)?.map { it.contract } != required.map { it.contract }) return false
        // A potential subtype query must never initiate a TS query.
        if (registry.named.knows(id)) registry.row(id)
        if (registry.named.knows(other.id)) registry.row(other.id)
        val ops = TypeOperations(registry.plan,registry.rows)
        return try {
            if (!ops.assignable(registry.argumentType(reference),registry.argumentType(other.reference))) return false
            val source = registry.rows[id] ?: return false
            val target = registry.rows[other.id] ?: return false
            target.parts.all { required ->
                val actual = source.parts.firstOrNull { it.text == required.text }
                when {
                    actual == null -> required.optional
                    !required.writable -> true
                    else -> actual.writable && ops.assignable(required.writeType(registry.plan.exactOptional),
                        actual.writeType(registry.plan.exactOptional))
                }
            }
        } catch (_: NoRule) { false }
    }
    override fun toString() = registry.named.label(id) ?: registry.rows[id]?.describe() ?: "TS object"
    override fun renderForReadability() = toString()
}

// A source class can be mentioned in a return type before its properties
// have resolved. Retain its Kotlin identity without guessing a JS shape.
internal fun ConeTypeProjection.viewArgument(session: FirSession?): TsType? {
    val value = type ?: return TsType("unknown")
    return try { typed(value,session) }
    catch (_: IllegalArgumentException) {
        val id = value.classId ?: return null
        if (id == inferId || id.isLocal || id.isNestedClass || value.typeArguments.isNotEmpty() || value.hasError()) return null
        val reference = TsType("kotlin",id.asSingleFqName().asString())
        if (value.isMarkedNullable) unary("nullable",reference) else reference
    }
}

internal fun ConeKotlinType.effectiveView(registry: TypeProjection? = null, session: FirSession? = null): TsView? {
    if (registry!=null) editorKey(registry,session)?.let { return TsView(it,registry) }
    val view = attributes[TsView::class] ?: registry?.let { r -> rawViewKey()?.let { TsView(it,r) } } ?: return null
    val args = abbreviatedType?.typeArguments ?: return view
    if (args.isEmpty() || !view.registry.named.generic(view.id)) return view
    val types = args.map { it.viewArgument(session) ?: TsType("unknown") }
    return TsView(view.registry.named.specialize(view.id,types),view.registry)
}

internal const val EDITOR_TYPES = "dev.kjs.editor.named."
internal fun ClassId.editorRow():String? {
    val pkg=packageFqName.asString()
    if (!pkg.startsWith(EDITOR_TYPES)) return null
    return pkg.substringAfterLast('.').takeIf(rowKey::matches)
}

internal fun ConeKotlinType.editorKey(registry:TypeProjection,session:FirSession?=null):String? {
    val id=classId ?: return null
    val key=id.editorRow() ?: return null
    if (id.isNestedClass) return registry.named.valueFor(key)
    if (!registry.named.generic(key)) return key
    val args=typeArguments.map { arg->
        arg.type?.editorKey(registry,session)?.let { TsType("shape",it) } ?: arg.viewArgument(session) ?: TsType("unknown")
    }
    return registry.named.specialize(key,args+registry.named.arguments(key,args).orEmpty())
}

internal fun ConeKotlinType.viewKey(registry: TypeProjection? = null): String? =
    effectiveView(registry)?.id ?: rawViewKey()

// LL FIR may keep the literal argument lazy until the first body resolve.
// Accept only the exact generated row ID on a resolved @JsView annotation.
private val viewLiteral = Regex("""(?:@(?:dev\.kjs\.)?JsView)?\(\s*"(row_[0-9a-f]{24})"\s*\)""")
private fun FirAnnotation.sourceRow(): String? = source?.text?.toString()?.let { viewLiteral.matchEntire(it)?.groupValues?.get(1) }

private fun ConeKotlinType.rawViewKey(): String? {
    val id = classId ?: return null
    if (!id.packageFqName.isRoot && id.packageFqName.parent().asString()=="dev.kjs.editor" && id.shortClassName==inferId.shortClassName)
        return id.packageFqName.shortName().asString().takeIf(rowKey::matches)
    if (id.packageFqName.asString() == LEGACY_PROJECTIONS) return id.shortClassName.asString()
    if (id != inferId) return null
    // IDEA library sessions may retain only the binary type annotation.
    for (annotation in customAnnotations) {
        val owner = (annotation.annotationTypeRef as? FirResolvedTypeRef)?.coneType?.classId ?: continue
        if (owner != annotationId) continue
        val value = annotation.argumentMapping.mapping[valueName] as? FirLiteralExpression
        return (value?.value as? String)?.takeIf(rowKey::matches) ?: annotation.sourceRow()
    }
    return null
}

internal class JsTypeAttributes(session: FirSession, private val registrar: QueryRegistrar) : FirTypeAttributeExtension(session) {
    init { if (registrar.viewFactoryEnabled) session.installPropertyViews() }
    @OptIn(UnresolvedExpressionTypeAccess::class)
    override fun extractAttributeFromAnnotation(annotation: FirAnnotation): ConeAttribute<*>? {
        val id = (annotation.annotationTypeRef as? FirResolvedTypeRef)?.coneType?.classId ?: return null
        if (id == storageId) return NativeStorage
        if (id != annotationId) return null
        val literal = (annotation as? FirAnnotationCall)?.argumentList?.arguments?.singleOrNull() as? FirLiteralExpression
        if (literal?.value is String && literal.coneTypeOrNull == null)
            literal.replaceConeTypeOrNull(session.builtinTypes.stringType.coneType)
        val text = with(session) { annotation.getStringArgument(valueName) } ?: annotation.sourceRow() ?: return null
        if (text=="kjs:resizable") return JsResizable
        val client = registrar.client(session) ?: return null
        if (rowKey.matches(text)) return TsView(text,client.projection)
        val result = client.resolve(TypeCall(Binding("view","(): $text"), emptyList())) as? Outcome.Resolved ?: return null
        return if (result.type.kind == "shape") TsView(result.type.text,client.projection) else null
    }

    override fun convertAttributeToAnnotation(attribute: ConeAttribute<*>): FirAnnotation? {
        if (attribute === NativeStorage) return buildAnnotation {
            annotationTypeRef = buildResolvedTypeRef { coneType = storageId.constructClassLikeType(emptyArray(),false) }
            argumentMapping = buildAnnotationArgumentMapping {}
        }
        if (attribute !is TsView) return null
        return buildAnnotation {
            annotationTypeRef = buildResolvedTypeRef { coneType = annotationId.constructClassLikeType(emptyArray(),false) }
            argumentMapping = buildAnnotationArgumentMapping {
                mapping[valueName] = buildLiteralExpression(null,ConstantValueKind.String,attribute.id,null,true)
            }
        }
    }
}

fun subtyping(original: Boolean?, state: TypeCheckerState, sub: KotlinTypeMarker, sup: KotlinTypeMarker): Boolean? {
    if (original != null || sub !is ConeClassLikeType || sup !is ConeClassLikeType) return original
    // An explicit TS alias, projected property or function parameter must
    // not turn an existing Kotlin Array into a resizable JS array.
    if (sup.classId==arrayId && sup.attributes[JsResizable::class]!=null &&
        sub.classId==arrayId && sub.attributes[JsResizable::class]==null) return false
    if (sup.attributes[NativeStorage::class]!=null && sup.nativeCollectionName(null)!=null &&
        sub.classId != StandardClassIds.Nothing &&
        sub.nativeCollectionName((state.typeSystemContext as? ConeTypeContext)?.session)==null) return false
    if (sup.classId != inferId) return null
    val session = (state.typeSystemContext as? ConeTypeContext)?.session
    val target = sup.effectiveView(session?.tsTypesOrNull()?.projection,session) ?: return null
    if (sub.classId != inferId) {
        if (sub.isMarkedNullable && !sup.isMarkedNullable) return null
        return target.acceptsKotlin(sub,session ?: return null)
    }
    val actual = sub.effectiveView(target.registry,session) ?: return false
    // A veto preserves K2's own nullability checks and constraint solver.
    return if (actual.isSubtypeOf(target)) null else false
}

fun nullableUnion(original: List<ConeAttribute<*>>, types: List<KotlinTypeMarker>): List<ConeAttribute<*>> {
    if (original.any { it is TsView }) return original
    // A pending generic ("key" to mutableSetOf(...)) contributes a stub
    // when K2 solves the enclosing Map's value. Neither a stub nor a null
    // result can supply non-native storage. A real unmarked branch still wins.
    fun inactive(t: KotlinTypeMarker) = t is ConeStubTypeForTypeVariableInSubtyping ||
        (t as? ConeClassLikeType)?.classId==StandardClassIds.Nothing
    if (original.none { it === NativeStorage } && types.any(::inactive)) {
        val real = types.filterNot(::inactive)
        val first = real.firstOrNull() as? ConeClassLikeType
        if (first?.attributes?.get(NativeStorage::class) != null &&
            real.all { it is ConeClassLikeType && it.classId==first.classId && it.attributes[NativeStorage::class]!=null })
            return original + NativeStorage
    }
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

internal data class MemberKey(val id: String, val action: String = "") : GeneratedDeclarationKey()
internal fun FirCallableSymbol<*>.rowKeyOrNull(): String? {
    val cls = callableId?.classId ?: return ((fir.origin as? FirDeclarationOrigin.Plugin)?.key as? MemberKey)?.id
    if (cls.packageFqName.asString() == LEGACY_PROJECTIONS) return cls.shortClassName.asString()
    if (cls != inferId && cls.editorRow()==null) return null
    return ((fir.origin as? FirDeclarationOrigin.Plugin)?.key as? MemberKey)?.id
}

private object ScopeKey : ScopeSessionKey<Pair<FirTypeScope,TsView>,RowScope>()
internal class RowScope(private val base: FirTypeScope, private val session: FirSession, val view: TsView,
                        private val declaredOwner:FirRegularClassSymbol?=null) : FirDelegatingTypeScope(base) {
    private val owner by lazy { declaredOwner ?: session.symbolProvider.getClassLikeSymbolByClassId(inferId) as FirRegularClassSymbol }
    private val types = session.tsTypes()
    private val registry = view.registry
    private val fields by lazy { registry.row(view.id).parts.associateBy { Name.identifier(it.text) } }
    private val props = ConcurrentHashMap<Name,FirPropertySymbol>()
    private val functions = ConcurrentHashMap<Pair<Name,Int>,FirNamedFunctionSymbol>()
    private val key = MemberKey(view.id)
    private val operations = ConcurrentHashMap<Pair<Name,Int>,FirNamedFunctionSymbol>()
    private val invocation = registry.invocation(view.id)
    private val invokeName = Name.identifier("invoke")
    override fun getCallableNames() = (base.getCallableNames() + fields.keys).let { if (invocation == null) it else it + invokeName }
    override fun mayContainName(name: Name) = name in fields || (name == invokeName && invocation != null) || base.mayContainName(name)
    private fun member(name: Name): TsType? {
        val f = fields[name] ?: return null
        return if (f.kind == "pending") registry.member(view.id,f.text) else f
    }

    override fun processPropertiesByName(name: Name, processor: (FirVariableSymbol<*>) -> Unit) {
        val f = member(name) ?: return base.processPropertiesByName(name,processor)
        if (f.kind in setOf("operator","operation","remoteMethod")) return
        processor(props.computeIfAbsent(name) {
            with(types) {
                createMemberProperty(owner,key,name,type(f.readType(),registry,declaredOwner).asProjectedMember(),
                    isVal = !f.writable,hasBackingField = false) {
                    modality = Modality.ABSTRACT
                    status { isExternal = true }
                }.symbol
            }
        })
    }

    override fun processFunctionsByName(name: Name, processor: (FirNamedFunctionSymbol) -> Unit) {
        if (name == invokeName && invocation != null) {
            for ((index,binding) in invocation.withIndex()) processor(functions.computeIfAbsent(name to index) {
                val result = binding.classType(binding.result)
                types.createMemberFunction(owner,InvokeKey(binding),name,result) {
                    modality = Modality.ABSTRACT
                    status { isOperator = true }
                    binding.context?.let { contextReceiver(binding.classType(it)) }
                    for (p in binding.generics) typeParameter(Name.identifier(p.text)) {
                        p.parts.singleOrNull()?.let { bound(types.type(registry.project(it),registry)) }
                    }
                    for (param in binding.parameters) {
                        val fn = binding.callbacks[param.text]?.type
                        val type = if (fn==null) param.only else fn.copy(parts=fn.parts.dropLast(1)+TsType("unknown"))
                        valueParameter(Name.identifier(param.text),{ variables ->
                            fun resolve(t: TsType): ConeKotlinType = when (t.kind) {
                                "param" -> variables[binding.generics.indexOfFirst { it.text==t.text }]
                                    .symbol.constructType(emptyArray(),false)
                                "function" -> ClassId.topLevel(FqName("kotlin.Function"+(t.parts.size-1)))
                                    .constructClassLikeType(t.parts.map(::resolve).toTypedArray(),false)
                                "array","readonlyArray" -> {
                                    val item = resolve(t.only)
                                    arrayId.constructClassLikeType(arrayOf(if(t.kind=="array") item else ConeKotlinTypeProjectionOut(item)),false)
                                }
                                "nullable" -> resolve(t.only).nullableView(t.text,session)
                                else -> types.type(registry.project(t),registry)
                            }
                            resolve(type)
                        },hasDefaultValue = param.kind == "optional")
                    }
                }.symbol
            })
            return
        }
        val method = member(name) ?: return base.processFunctionsByName(name,processor)
        if (method.kind == "operation") {
            val action = method[0].text
            // K2 owns overload resolution for the Kotlin syntax. The first
            // candidate leaves generics implicit. Explicit type arguments
            // are checked by the same TS overload set during refinement.
            val fixed = method.parts.drop(1).singleOrNull()?.takeIf { it.kind=="signature" }
                ?.get(1)?.parts?.takeIf { params -> params.none { it.kind=="rest" } }
            val callbacks = fixed?.indices?.filter { fixed[it].kind=="required" && fixed[it].only.kind=="fn" }.orEmpty()
            val counts = mutableSetOf(callbacks.size)
            for (sig in method.parts.drop(1)) if (sig.kind == "signature") {
                val params = sig[0].parts
                val minimum = params.indexOfLast { it[1] == TsType.missing } + 1
                counts.addAll(maxOf(minimum,1)..params.size)
            }
            for (count in counts) processor(operations.computeIfAbsent(name to count) {
                val any = session.builtinTypes.nullableAnyType.coneType
                types.createMemberFunction(owner,MemberKey(view.id,action),name,any) {
                    modality = Modality.ABSTRACT
                    status { isExternal = true; isOperator = name == invokeName && action!="method" }
                    repeat(count) { i -> typeParameter(Name.identifier("T$i")) }
                    // A Kotlin trailing lambda needs a real parameter. K2 will
                    // refine the input types for this candidate at the call.
                    if (fixed != null && callbacks.isNotEmpty()) {
                        for ((i,param) in fixed.withIndex()) {
                            val slot = callbacks.indexOf(i)
                            if (slot in 0 until count) {
                                val arity = param.only[0].parts.size
                                // Keep each Kotlin callback result variable
                                // free while the TS plan refines its inputs.
                                valueParameter(Name.identifier("p$i"), { variables ->
                                    val result = variables[slot].symbol.constructType(emptyArray(),false)
                                    val inputs = List(arity) { ConeDynamicType.create(session) }
                                    ClassId.topLevel(FqName("kotlin.Function$arity"))
                                        .constructClassLikeType((inputs+result).toTypedArray(),false)
                                })
                            } else valueParameter(Name.identifier("p$i"),ConeDynamicType.create(session),
                                hasDefaultValue=param.kind=="optional")
                        }
                    } else valueParameter(Name.identifier("args"),
                        arrayId.constructClassLikeType(arrayOf(ConeKotlinTypeProjectionOut(any)),false),isVararg=true)
                }.symbol
            })
            return
        }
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
    val view = type.effectiveView(session.tsTypesOrNull()?.projection,session) ?: return base
    return scopes.getOrBuild(base to view,ScopeKey) { RowScope(base,session,view) }
}

// This hook only accepts an is/!is check with a proven runtime export.
// Pure interfaces and all other Kotlin diagnostics remain with K2.
fun classTest(context: CheckerContext, expression: FirTypeOperatorCall): Boolean {
    if (expression.operation != FirOperation.IS && expression.operation != FirOperation.NOT_IS) return false
    val type = (expression.conversionTypeRef as? FirResolvedTypeRef)?.coneType ?: return false
    if (type.classId != inferId) return false
    val view = type.effectiveView(context.session.tsTypesOrNull()?.projection,context.session) ?: return false
    val alias = type.abbreviatedType?.classId?.asSingleFqName()?.asString()
    val constructor = view.registry.named.constructor(view.id,alias) ?: return false
    if (type.abbreviatedType?.typeArguments?.any { it !is ConeStarProjection } == true) return false
    val path = context.containingFile?.path ?: return false
    val source = expression.source ?: return false
    if (view.registry === Inference.cli.projection) {
        Inference.cli.classTests[CallSite(path,source.startOffset,source.endOffset)] = constructor
    }
    return true
}

// K2 ordinarily rejects a classifier and a property with one name. Only a
// matching pair from the same TS declaration has two legal symbol spaces.
fun dualDeclaration(a: FirBasedSymbol<*>, b: FirBasedSymbol<*>): Boolean {
    val alias = (a as? FirTypeAliasSymbol) ?: (b as? FirTypeAliasSymbol) ?: return false
    val property = (a as? FirPropertySymbol) ?: (b as? FirPropertySymbol) ?: return false
    if (!property.fir.status.isExternal || alias.classId.asSingleFqName() != property.callableId?.asSingleFqName()) return false
    val type = (alias.fir.expandedTypeRef as? FirResolvedTypeRef)?.coneType?.viewKey() ?: return false
    val value = (property.fir.returnTypeRef as? FirResolvedTypeRef)?.coneType?.viewKey() ?: return false
    return alias.moduleData.session.tsTypesOrNull()?.projection?.named?.paired(type,value) == true
}

// Let stock K2 resolve all ordinary arguments. Fill only a missing suffix
// when the alias actually denotes a TS declaration with defaults.
fun typeDefaults(error: ConeDiagnostic?, args: MutableList<ConeTypeProjection>,
                 symbol: FirClassLikeSymbol<*>, parts: List<FirQualifierPart>): ConeDiagnostic? {
    if (error !is ConeWrongNumberOfTypeArgumentsError || symbol !is FirTypeAliasSymbol || args.isNotEmpty()) return error
    val expanded = symbol.fir.expandedTypeRef
    val id = (expanded as? FirResolvedTypeRef)?.coneType?.viewKey()
        ?: expanded.annotations.firstNotNullOfOrNull { it.sourceRow() }
        ?: return error
    val session = symbol.moduleData.session
    val mapping = session.tsTypesOrNull() ?: return error
    val registry = mapping.projection ?: return error
    val supplied = parts.lastOrNull()?.typeArgumentList?.typeArguments?.map { it.toConeTypeProjection() } ?: return error
    return try {
        // With S = T preserve T verbatim, including Kotlin type variables,
        // annotations and projections not yet representable on the TS wire.
        val params = registry.plan.named[id]?.get(1)?.parts ?: return error
        val linked = supplied.toMutableList()
        for (p in params.drop(supplied.size)) {
            if (p[1].kind != "param") break
            val index = params.indexOfFirst { it.text == p[1].text }
            linked.add(linked.getOrNull(index) ?: break)
        }
        val defaults = if (linked.size==params.size) linked.drop(supplied.size) else {
            val inputs = supplied.map { it.viewArgument(session) ?: return error }
            registry.named.arguments(id,inputs)?.map { mapping.type(it,registry) } ?: return error
        }
        if (supplied.size+defaults.size != error.desiredCount) return error
        args.addAll(supplied)
        args.addAll(defaults)
        null
    } catch (_: NoRule) { error } catch (_: IllegalArgumentException) { error }
}

// Keep the shared marker out of diagnostics when its declaration is known.
// Rendering is read-only and does not expand a row or contact TypeScript.
fun namedDiagnostic(builder: StringBuilder, type: ConeSimpleKotlinType, marker: String): Boolean {
    if (type !is ConeClassLikeType || type.classId != inferId) return false
    val view = type.attributes[TsView::class] ?: return false
    val label = view.registry.named.label(view.id) ?: view.summary() ?: "{ … }"
    builder.append(label)
    val args = type.abbreviatedType?.typeArguments
    if (!args.isNullOrEmpty() && view.registry.named.generic(view.id)) {
        builder.append(args.joinToString(", ","<",">") { arg ->
            val t = arg.type
            val v = t?.attributes?.get(TsView::class)
            v?.registry?.named?.label(v.id) ?: t?.classId?.shortClassName?.asString() ?: "*"
        })
    }
    builder.append(marker)
    return true
}

fun diagnosticPath(original:String, diagnostic:org.jetbrains.kotlin.diagnostics.KtDiagnostic):String =
    diagnosticWithPath(original,diagnostic)

// Kotlin 2.4 passes a session, not an alias symbol. Only resolve a symbol
// when the type actually expanded to a JS view.
fun expandLegacyAlias(expanded: ConeKotlinType, input: ConeKotlinType, session: FirSession): ConeKotlinType {
    if (expanded === input || expanded.classId!=inferId) return expanded
    val id = input.classId?.takeUnless { it == inferId || it.isLocal } ?: return expanded
    return expandAlias(expanded,input,session.symbolProvider.getClassLikeSymbolByClassId(id))
}

// Freeze the applied identity before K2 interns diagnostic types or uses
// them as generic arguments. Abbreviations alone do not participate in
// Kotlin type equality, so Page<Book> and Page<Author> would share a key.
fun expandAlias(expanded: ConeKotlinType, input: ConeKotlinType, symbol: FirBasedSymbol<*>?): ConeKotlinType {
    if (symbol !is FirTypeAliasSymbol || expanded.classId != inferId) return expanded
    val session = symbol.moduleData.session
    val registry = session.tsTypesOrNull()?.projection ?: return expanded
    val key = expanded.rawViewKey() ?: expanded.attributes[TsView::class]?.id ?: return expanded
    if (!registry.named.knows(key)) return expanded
    val args = input.typeArguments.map { it.viewArgument(session) ?: return expanded }
    val native = try { registry.named.nativeAlias(key,args) } catch (_: NoRule) { null }
    if (native != null) {
        val type = session.tsTypes().type(native,registry)
        return if (expanded.isMarkedNullable) type.withNullability(true,session.typeContext) else type
    }
    if (!registry.named.generic(key)) return expanded
    val id = registry.named.specialize(key,args)
    return expanded.withAttributes(expanded.attributes.remove(TsView::class).add(TsView(id,registry)))
}
