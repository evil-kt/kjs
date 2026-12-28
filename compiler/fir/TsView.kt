@file:OptIn(org.jetbrains.kotlin.fir.extensions.FirExtensionApiInternals::class,
    org.jetbrains.kotlin.fir.scopes.DelicateScopeAPI::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)
package dev.kjs.query

import org.jetbrains.kotlin.text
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

private val annotationId = ClassId.topLevel(FqName("dev.kjs.JsView"))
private val valueName = Name.identifier("value")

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
        val required = other.registry.invocation(other.id)
        if (required != null && registry.invocation(id)?.map { it.contract } != required.map { it.contract }) return false
        // A potential subtype query must never initiate a TS query.
        if (registry.named.knows(id)) registry.row(id)
        if (registry.named.knows(other.id)) registry.row(other.id)
        val ops = registry.operations()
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
    registry.bindingRecords.byId[key]?.let { template ->
        val args = typeArguments.map { it.viewArgument(session) ?: TsType("unknown") }
        return template.view(registry,args)
    }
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
    init { if (session.kind==FirSession.Kind.Library && registrar.enabled(session)) session.installPropertyViews() }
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
    private val template = registry.bindingRecords.byId[view.id]
    private val fields by lazy { (template?.record ?: registry.row(view.id)).parts.associateBy { Name.identifier(it.text) } }
    private val props = ConcurrentHashMap<Name,FirPropertySymbol>()
    private val functions = ConcurrentHashMap<Pair<Name,Int>,FirNamedFunctionSymbol>()
    private val key = MemberKey(view.id)
    private val operations = ConcurrentHashMap<Pair<Name,Int>,FirNamedFunctionSymbol>()
    // The native-list variant always requires its discriminating input.
    // Omitting an optional array still selects the original signature.
    private val invocation = registry.invocation(view.id)?.flatMap { binding ->
        val input = binding.parameters.singleOrNull { it.kind=="required" && it.only.kind=="readonlyArray" }
            ?: binding.parameters.singleOrNull {
                it.kind=="optional" && it.only.kind=="readonlyArray" && it.only.only.kind=="param"
            }
        val direct = binding to null
        if (input!=null && session.hasNativeLists()) listOf(direct,binding to input.text) else listOf(direct)
    }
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
                val field = if (template == null) type(f.readType(),registry,declaredOwner)
                    else bindingType(f.readType(), registry, session) { variable ->
                        owner.typeParameterSymbols[template.variables.indexOf(variable)].constructType(emptyArray(),false)
                    }
                createMemberProperty(owner,key,name,field.asProjectedMember(),
                    isVal = !f.writable,hasBackingField = false) {
                    modality = Modality.ABSTRACT
                    status { isExternal = true }
                }.symbol
            }
        })
    }

    override fun processFunctionsByName(name: Name, processor: (FirNamedFunctionSymbol) -> Unit) {
        if (name == invokeName && invocation != null) {
            for ((index,variant) in invocation.withIndex()) processor(functions.computeIfAbsent(name to index) {
                val (binding,nativeList) = variant
                types.createMemberFunction(owner,InvokeKey(binding),name,{ variables ->
                    val args=binding.resultVariables.map { variable ->
                        variables[binding.generics.indexOfFirst { it.text==variable }].symbol.constructType(emptyArray(),false)
                    }
                    ClassId.topLevel(dslName(binding.result)).constructClassLikeType(args.toTypedArray(),false)
                }) {
                    modality = Modality.ABSTRACT
                    status { isOperator = true }
                    binding.context?.let { contextReceiver(binding.classType(it)) }
                    for (p in binding.generics) typeParameter(Name.identifier(p.text)) {
                        // A structural bound is checked after K2 has inferred the actual
                        // class. Nominal jsinfer bounds would reject plain Kotlin objects.
                        val limit=p.parts.singleOrNull()
                        if (limit?.kind=="record" && limit.parts.isEmpty()) bound(session.builtinTypes.anyType.coneType)
                        else if (limit!=null && limit.kind!="record" && limit.kind!="object")
                            bound(types.type(registry.project(limit),registry))
                    }
                    for (param in binding.parameters) {
                        val fn = binding.callbacks[param.text]?.type
                        val template = if (binding.recordInput(param.only))
                            unary("readonlyArray",TsType("unknown")) else param.only
                        val type = when {
                            param.text == nativeList -> template.copy(text="ArrayList")
                            fn!=null -> fn.copy(parts=fn.parts.dropLast(1)+TsType("unknown"))
                            param.text in binding.boxed -> TsType("unknown")
                            else -> binding.scalars[param.text]?.type ?: template
                        }
                        valueParameter(Name.identifier(param.text),{ variables ->
                            types.bindingType(type, registry, session) { variable ->
                                variables[binding.generics.indexOfFirst { it.text==variable }].symbol.constructType(emptyArray(),false)
                            }
                        },hasDefaultValue = binding.hasDefault(param) && param.text != nativeList)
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

internal fun members(base: FirTypeScope?, type: ConeClassLikeType, session: FirSession, scopes: ScopeSession): FirTypeScope? {
    if (base == null || type.classId != inferId) return base
    val view = type.effectiveView(session.tsTypesOrNull()?.projection,session) ?: return base
    return scopes.getOrBuild(base to view,ScopeKey) { RowScope(base,session,view) }
}
