@file:OptIn(org.jetbrains.kotlin.fir.expressions.UnresolvedExpressionTypeAccess::class)

package dev.kjs.query

import java.io.IOException
import java.io.File
import java.security.MessageDigest
import java.util.Collections
import org.jetbrains.kotlin.KtRealSourceElementKind
import org.jetbrains.kotlin.descriptors.Visibilities
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.declarations.FirProperty
import org.jetbrains.kotlin.fir.declarations.FirResolvePhase
import org.jetbrains.kotlin.fir.symbols.lazyResolveToPhaseWithCallableMembers
import org.jetbrains.kotlin.fir.resolve.providers.symbolProvider
import org.jetbrains.kotlin.fir.resolve.substitution.substitutorByMap
import org.jetbrains.kotlin.fir.symbols.impl.FirRegularClassSymbol
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.references.FirNamedReferenceWithCandidateBase
import org.jetbrains.kotlin.fir.symbols.impl.FirNamedFunctionSymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirConstructorSymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirPropertySymbol
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.name.ClassId

private fun FirExpression.arrayElements(): List<FirExpression>? {
    if (this !is FirFunctionCall || calleeReference.name.asString() != "arrayOf") return null
    val symbol = (calleeReference as? FirResolvedNamedReference)?.resolvedSymbol as? FirNamedFunctionSymbol
    if (symbol != null && symbol.callableId.asSingleFqName().asString() != "kotlin.arrayOf") return null
    val values = argumentList.arguments
    return (values.singleOrNull() as? FirVarargArgumentsExpression)?.arguments ?: values
}

// CallInfo has the original arguments. The checker sees a packed vararg.
internal fun Binding.arguments(args: List<FirExpression>): List<FirExpression> =
    args.flatMap { (it as? FirVarargArgumentsExpression)?.arguments ?: listOf(it) }.flatMap {
        if (it is FirSpreadArgumentExpression && it.isSpread && (dynamicResult || rowKey.matches(name.substringBefore('.'))))
            it.expression.arrayElements() ?: listOf(it)
        else listOf(it)
    }

internal fun FirExpression.pairElements(): List<FirExpression>? {
    if (this !is FirFunctionCall) return null
    // A generic 'to' involving an integer literal may still be a candidate
    // when K2 asks for the enclosing call's return type.
    val symbol = when (val ref = calleeReference) {
        is FirResolvedNamedReference -> ref.resolvedSymbol
        is FirNamedReferenceWithCandidateBase -> ref.candidateSymbol
        else -> return null
    }
    val values = argumentList.arguments
    if (symbol is FirNamedFunctionSymbol && symbol.callableId.asSingleFqName().asString() == "kotlin.to") {
        return listOf(explicitReceiver ?: return null, values.singleOrNull() ?: return null)
    }
    if (symbol is FirConstructorSymbol && symbol.callableId.classId?.asSingleFqName()?.asString() == "kotlin.Pair") return values
    return null
}

internal fun diagnosticArgument(args: List<FirExpression>, path: String): FirExpression? {
    var values = args
    var current: FirExpression? = null
    for (part in path.split('.')) {
        val index = part.toIntOrNull()
        if (index == null) {
            val call = current as? FirFunctionCall ?: break
            val pairs = call.argumentList.arguments.flatMap { (it as? FirVarargArgumentsExpression)?.arguments ?: listOf(it) }
            val pair = pairs.mapNotNull { it.pairElements() }.lastOrNull {
                (it.firstOrNull() as? FirLiteralExpression)?.value == part.removePrefix("!")
            } ?: break
            current = if (part.startsWith("!")) pair.first() else pair.last()
        } else current = values.getOrNull(index) ?: break
        values = current.arrayElements() ?: current.pairElements() ?: emptyList()
    }
    return current
}

// Literals are data. Kotlin source text is never evaluated by the checker.
internal fun FirExpression.propertySymbol(): FirPropertySymbol? =
    ((this as? FirPropertyAccessExpression)?.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol as? FirPropertySymbol

internal fun FirExpression.isUndefined() = propertySymbol()?.callableId?.asSingleFqName()?.asString() == "kotlin.js.undefined"

internal fun TypeProjection.member(arg: FirExpression,session:FirSession?=null): TsType? {
    val symbol = arg.propertySymbol() ?: return null
    val receiver = (arg as? FirPropertyAccessExpression)?.dispatchReceiver?.coneTypeOrNull
    // K2 substitutes the getter for a generic receiver. The setter may
    // depend on another parameter of the same concrete application.
    val applied = if (symbol.callableId?.classId?.editorRow()!=null) receiver?.editorKey(this,session) else null
    val name = applied ?: symbol.rowKeyOrNull() ?: return null
    if (!contains(name)) return null
    return member(name, symbol.name.asString())
}

// A nested Kotlin vararg factory can still have fresh type variables when
// FIR asks for the outer TS candidate. Read homogeneous element evidence
// from the resolved standard factory. K2 checks the final types as usual.
private fun TypeProjection.collectionLiteral(call: FirFunctionCall, session: FirSession, annotated: Boolean): TsType? {
    val type = call.coneTypeOrNull ?: return null
    if (type.typeArguments.none { it.type is ConeTypeVariableType }) return null
    val name = type.nativeCollectionName(session) ?: return null
    val symbol = when (val ref=call.calleeReference) {
        is FirResolvedNamedReference -> ref.resolvedSymbol
        is FirNamedReferenceWithCandidateBase -> ref.candidateSymbol
        else -> null
    } as? FirNamedFunctionSymbol ?: return null
    if (symbol.callableId.packageName.asString()!="kotlin.collections" ||
        symbol.valueParameterSymbols.singleOrNull()?.isVararg!=true ||
        call.typeArguments.any { it.source?.kind==KtRealSourceElementKind }) return null
    val raw = call.argumentList.arguments
    val elements = (raw.singleOrNull() as? FirVarargArgumentsExpression)?.arguments ?: raw
    if (elements.isEmpty() || elements.any { it is FirSpreadArgumentExpression }) return null
    val slots = if (name.endsWith("Map")) {
        val pairs = elements.map { it.pairElements() ?: return null }
        listOf(pairs.map { it[0] },pairs.map { it[1] })
    } else listOf(elements)
    val values = slots.map { slot ->
        slot.map { argument(it,true,annotated,session).widen() }.distinct().singleOrNull() ?: return null
    }
    return TsType(collectionKind(name),name,values)
}

// A nested factory can still be Carrier<TypeVariable(T)> when K2 resolves
// the enclosing record. Only a direct T -> Carrier<T> call proves the
// payload. Leave explicit type arguments and transformed results to K2.
private fun FirFunctionCall.carrierArgument(result: ConeKotlinType): FirExpression? {
    if (result.typeArguments.singleOrNull()?.type !is ConeTypeVariableType ||
        typeArguments.any { it.source?.kind == KtRealSourceElementKind }) return null
    val symbol = when (val ref = calleeReference) {
        is FirResolvedNamedReference -> ref.resolvedSymbol
        is FirNamedReferenceWithCandidateBase -> ref.candidateSymbol
        else -> null
    } as? FirNamedFunctionSymbol ?: return null
    val parameter = symbol.valueParameterSymbols.singleOrNull()?.resolvedReturnType as? ConeTypeParameterType ?: return null
    val output = symbol.resolvedReturnType
    if (parameter.isMarkedNullable || output.classId != result.classId ||
        output.typeArguments.singleOrNull()?.type != parameter) return null
    return argumentList.arguments.singleOrNull()
}

private fun TypeProjection.argument(arg: FirExpression, contextual: Boolean, annotated: Boolean, session: FirSession? = null): TsType {
    if (arg is FirNamedArgumentExpression) throw IllegalArgumentException("Use positional TS arguments")
    if (contextual && arg is FirAnonymousFunctionExpression) {
        val fn = arg.anonymousFunction
        return TsType("lambda", if (fn.hasExplicitParameterList) fn.valueParameters.size.toString() else "-1")
    }
    if (annotated) arg.pairElements()?.let { pair ->
        return TsType("pair", parts = pair.map { argument(it, false, true, session) })
    }
    arg.arrayElements()?.let { items -> return TsType("list", parts = items.map { argument(it, false, annotated, session) }) }
    if (contextual && session != null && arg is FirFunctionCall)
        collectionLiteral(arg,session,annotated)?.let { return it }
    // During overload collection arrayListOf may still have a fresh E.
    // Recover the element evidence only for the real standard factories.
    if (contextual && session != null && arg is FirFunctionCall &&
        arg.calleeReference.name.asString() in setOf("arrayListOf","mutableListOf")) {
        val symbol = when (val ref = arg.calleeReference) {
            is FirResolvedNamedReference -> ref.resolvedSymbol
            is FirNamedReferenceWithCandidateBase -> ref.candidateSymbol
            else -> null
        } as? FirNamedFunctionSymbol
        if (symbol?.callableId?.packageName?.asString() == "kotlin.collections" && session.hasNativeLists()) {
            val raw = arg.argumentList.arguments
            val items = (raw.singleOrNull() as? FirVarargArgumentsExpression)?.arguments ?: raw
            if (items.isNotEmpty() && items.none { it is FirSpreadArgumentExpression }) {
                val values = items.map { argument(it,contextual,annotated,session).widen() }
                return TsType("array","ArrayList",listOf(union(values)))
            }
        }
    }
    val original = if (session!=null)
        arg.storageEvidence(session) ?: arg.coneTypeOrNull else arg.coneTypeOrNull
    val type = if (original is ConeIntegerLiteralType) original.getApproximatedType() else original
    if (arg.isUndefined()) return TsType("undefined")
    // An explicit widening of an existing JS object does not change its
    // runtime representation. Only the standard identity cast proves this.
    if (annotated && type?.classId==org.jetbrains.kotlin.name.StandardClassIds.Any && arg is FirFunctionCall) {
        val fn=(arg.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol as? FirNamedFunctionSymbol
        val source=arg.explicitReceiver?.coneTypeOrNull
        if (fn?.callableId?.asSingleFqName()?.asString()=="kotlin.js.unsafeCast" && source!=null &&
            !source.isMarkedNullable && source.viewKey(this)!=null) return typed(source,session)
    }
    if (type?.isMarkedNullable == true) member(arg)?.let { return it.readType() }
    if (arg is FirLiteralExpression) {
        when (val v = arg.value) {
            null -> return TsType("null")
            is String -> return TsType("text", v)
            is Boolean -> return TsType("bool", v.toString())
            is Number -> {
                if (type?.classId?.asSingleFqName()?.asString() == "kotlin.Int") return TsType("int", v.toString())
                if (v !is Long && v.toDouble().isFinite()) return TsType("numeric", v.toString())
            }
        }
    }
    // Stored pairs carry their element types, but no longer prove literal keys.
    if (annotated && type?.classId?.asSingleFqName()?.asString() == "kotlin.Pair" && !type.isMarkedNullable)
        return TsType("pair", parts = type.typeArguments.map { typed(it.type,session) })
    val ref = if (session != null && annotated && type != null && !type.isMarkedNullable)
        type.nativeType(session) else null
    if (ref != null && arg is FirFunctionCall) arg.carrierArgument(type!!)?.let { input ->
        val payload = argument(input, false, true, session).widen()
        return ref.application(listOf(payload))
    }
    if (ref != null) return ref.application(type!!.typeArguments.map { typed(it.type, session) })
    val view = typed(type,session)
    if (arg is FirFunctionCall && view.kind == "shape") {
        val fields = type?.attributes?.get(JsEvidence::class)?.metadata
        if (fields?.kind == "record") return view.copy(parts=listOf(fields))
    }
    return view
}

private fun TsType.containsExternal(): Boolean = kind == "externalType" || parts.any { it.containsExternal() }

private class UnmappedType(val type: ConeKotlinType?) :
    IllegalArgumentException("Cannot send argument type $type to TypeScript")

// A Kotlin instance keeps its nominal identity. Only public properties
// backed by the kjs JS naming contract are available for outbound checks.
@OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class, org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)
internal fun plainData(type: ConeKotlinType, session: FirSession, external: Boolean = false): TsType? {
    val active = mutableSetOf<ClassId>()
    var remaining = 64
    fun visit(t: ConeKotlinType, depth: Int): TsType? {
        if (--remaining < 0 || depth > 8 || t is ConeDynamicType) return null
        val id = t.classId ?: return null
        val name = id.asSingleFqName().asString()
        val storage = t.nativeCollectionName(session)
        val native = if (external) t.nativeType(session) else null
        val result = if (t.binaryName(session) != null) {
            return typed(t,session)
        } else if (native != null) {
            native.application(t.typeArguments.map { arg ->
                val item = arg.type ?: return null
                if (item is ConeTypeVariableType || item is ConeTypeParameterType) TsType("unknown")
                else visit(item,depth+1) ?: typed(item,session)
            })
        } else if (storage != null) {
            if (t.typeArguments.any { it.type == null || it is ConeKotlinTypeProjectionIn }) return null
            t.collectionArgument(storage) { visit(it,depth+1) ?: return null }
        } else when (name) {
            "dev.kjs.jsinfer" -> return typed(t,session)
            "kotlin.String", "kotlin.Int", "kotlin.Double", "kotlin.Boolean" -> return typed(t)
            "kotlin.Array" -> {
                val item = t.typeArguments.singleOrNull() ?: return null
                if (item is ConeKotlinTypeProjectionIn) return null
                val value = visit(item.type ?: return null, depth+1) ?: return null
                kotlinArray(t,item,value)
            }
            else -> {
                if (id.isLocal || id.isNestedClass || (!external && t.typeArguments.isNotEmpty()) || !active.add(id)) return null
                if (!name.matches(dataClassName)) return null
                val symbol = session.symbolProvider.getClassLikeSymbolByClassId(id) as? FirRegularClassSymbol ?: return null
                val declaration = symbol.fir
                if (!declaration.origin.fromSource) return null
                // In an editor another file's constructor properties may not
                // have resolved types yet. Request signatures only, never bodies.
                symbol.lazyResolveToPhaseWithCallableMembers(FirResolvePhase.STATUS)
                val status = declaration.status
                val nativeInterface = status.isExternal &&
                    declaration.classKind == org.jetbrains.kotlin.descriptors.ClassKind.INTERFACE
                if (status.isInline || !nativeInterface &&
                    (status.isExternal || declaration.classKind != org.jetbrains.kotlin.descriptors.ClassKind.CLASS)) return null
                // Never trigger a declaration generator during call resolution.
                if (declaration.superTypeRefs.any {
                    val parent=(it as? FirResolvedTypeRef)?.coneType?.classId
                    parent?.editorRow()==null && parent?.asSingleFqName()?.asString() != "kotlin.Any"
                }) return null
                val substitute = if (t.typeArguments.isEmpty()) null else {
                    if (symbol.typeParameterSymbols.size != t.typeArguments.size) return null
                    val applied = t.typeArguments.map { it as? ConeKotlinType ?: return null }
                    substitutorByMap(symbol.typeParameterSymbols.zip(applied).toMap(),session)
                }
                val fields = declaration.declarations.filterIsInstance<FirProperty>().mapNotNull { property ->
                    val key = property.publicJsName(session) ?: return@mapNotNull null
                    val propertyType = (property.returnTypeRef as? FirResolvedTypeRef)?.coneType ?: return@mapNotNull null
                    val writable = property.isVar && property.setter?.status?.visibility == Visibilities.Public
                    val applied = substitute?.substituteOrSelf(propertyType) ?: propertyType
                    val value = visit(applied,depth+1) ?: return@mapNotNull null
                    field(key,value,writable)
                }
                active.remove(id)
                if (fields.isEmpty()) return null
                val row = TsType("record",parts=fields)
                if (external || nativeInterface) row else TsType("kotlin", name, listOf(row))
            }
        }
        // The caller of plainData applies the outer nullability once.
        return if (depth > 0 && t.isMarkedNullable) unary("nullable",result) else result
    }
    return visit(type,0)
}

private val dataClassName = Regex("[a-zA-Z_][a-zA-Z0-9_]*(\\.[a-zA-Z_][a-zA-Z0-9_]*)*")

// Send a fixed Array as a readonly source, including to the TS checker.
// Kotlin can still assign elements after a generic round trip.
private fun kotlinArray(type:ConeKotlinType, item:ConeTypeProjection, element:TsType):TsType {
    val parts = listOfNotNull(element,type.attributes[JsEvidence::class]?.metadata)
    return when {
        item is ConeKotlinTypeProjectionOut -> TsType("readonlyArray",parts=parts)
        type.attributes[JsResizable::class]!=null -> TsType("array",parts=parts)
        else -> TsType("readonlyArray","KotlinArray",parts)
    }
}

// A foreign callback may return an opaque interface. Keep the classifier as a
// local type witness, without inventing members or a TS declaration for it.
@OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class)
private fun opaqueResult(type:ConeKotlinType, session:FirSession): TsType? {
    val id = type.classId ?: return null
    if (id.isLocal || id.isNestedClass || type.typeArguments.isNotEmpty()) return null
    val symbol = session.symbolProvider.getClassLikeSymbolByClassId(id) as? FirRegularClassSymbol ?: return null
    if (!symbol.fir.status.isExternal ||
        symbol.fir.classKind != org.jetbrains.kotlin.descriptors.ClassKind.INTERFACE) return null
    return TsType("kotlin",id.asSingleFqName().asString())
}

internal fun typed(type: ConeKotlinType?, session: FirSession? = null, callbackResult:Boolean = false): TsType {
    if (type is ConeDynamicType) return TsType("dynamic")
    val id = type?.classId
    val name = id?.asSingleFqName()?.asString()
    val undefined = type?.attributes?.get(JsUndefined::class)
    val collection = type?.nativeCollectionName(session)
    val editor=if (id?.editorRow()!=null) session?.tsTypesOrNull()?.projection?.let { type.editorKey(it,session) } else null
    val value = if (editor!=null) TsType("shape",editor)
        else if (collection != null) type.collectionArgument(collection) { typed(it,session) } else when (name) {
        "kotlin.js.Promise","kotlin.js.JsPromiseLike","kotlin.js.JsAsyncIterable","kotlin.js.JsIterable","kotlin.js.JsIterator","kotlin.js.JsIterableIterator" -> {
            val item = type.typeArguments.singleOrNull()?.type ?: throw UnmappedType(type)
            val kind = when (id) {
                promiseId -> "promise"
                thenableId -> "promiseLike"
                asyncIterableId -> "asyncIterable"
                else -> iterationTypes.entries.single { it.value==id }.key
            }
            unary(kind,typed(item,session,callbackResult))
        }
        "dev.kjs.jsinfer" -> TsType("shape",type.viewKey(session?.tsTypesOrNull()?.projection) ?: throw UnmappedType(type))
        "kotlin.Array", "kotlin.collections.ArrayList", "kotlin.js.collections.JsArray", "kotlin.js.collections.JsReadonlyArray" -> {
            if (name=="kotlin.collections.ArrayList" && (session==null || !session.hasNativeLists())) throw UnmappedType(type)
            val item = type.typeArguments.singleOrNull() ?: throw UnmappedType(type)
            if (item is ConeKotlinTypeProjectionIn) throw IllegalArgumentException("Cannot read an in-projected array as a typed TS array")
            val element = item.type ?: throw IllegalArgumentException("Expected an array with a known element type")
            val tag = type.attributes.get(JsEvidence::class)?.metadata
            if (name=="kotlin.Array") kotlinArray(type,item,typed(element,session,callbackResult))
            else TsType(if (item is ConeKotlinTypeProjectionOut || name.endsWith(".JsReadonlyArray")) "readonlyArray" else "array",
                text=name.substringAfterLast('.'), parts=listOfNotNull(typed(element,session,callbackResult),tag))
        }
        "kotlin.String" -> TsType("string")
        "kotlin.Int" -> TsType("int")
        "kotlin.Double", "kotlin.Float", "kotlin.Short", "kotlin.Byte" -> TsType("number")
        "kotlin.Boolean" -> TsType("boolean")
        "kotlin.Unit" -> TsType("void")
        "kotlin.Function" -> TsType("callable")
        "kotlin.Nothing" -> TsType(if (!type.isMarkedNullable) "never" else if (undefined != null) "undefined" else "null")
        "kotlin.Any" -> TsType("unknown")
        else -> when {
            type?.attributes?.get(TsView::class)!=null -> TsType("shape",checkNotNull(type.viewKey()))
            id?.packageFqName?.asString() == LEGACY_PROJECTIONS -> TsType("shape", id.shortClassName.asString())
            name!=null && suspendCallableName.matches(name) -> {
                val args = type.typeArguments.mapIndexed { i,arg -> typed(arg.type,session,i==type.typeArguments.lastIndex) }
                val result = if (args.last().isPromise) args.last().only else args.last()
                TsType("function",parts=args.dropLast(1)+unary("promise",result))
            }
            name!=null && (referenceName.matches(name) || name.startsWith("kotlin.Function") &&
                name.removePrefix("kotlin.Function").toIntOrNull() != null) ->
                TsType("function", parts = type.typeArguments.mapIndexed { i,arg ->
                    typed(arg.type,session,i==type.typeArguments.lastIndex)
                })
            session != null && type != null -> type.binaryName(session)?.let { TsType("binary",it) }
                ?: plainData(type,session) ?: (if(callbackResult) opaqueResult(type,session) else null)
                ?: throw UnmappedType(type)
            else -> throw UnmappedType(type)
        }
    }
    if (type?.isMarkedNullable != true || value.kind in setOf("null", "undefined", "unknown")) return value
    val tag = if (undefined == null) "" else if (undefined.alsoNull) "both" else "undefined"
    return TsType("nullable", tag, listOf(value))
}

// One cache per immutable TS environment. Sessions only exchange value types,
// never FIR nodes, PSI objects or symbols.
internal class Inference(private val endpoint: String?,
                         private val compare: Boolean = System.getenv("KJS_INFERENCE_MODE") == "checker",
                         val packages:Set<String> = emptySet(),
                         private val editorNames:Map<String,String> = emptyMap(),
                         private val language: LanguageRuntime = ProjectLanguage(),
                         checkCancelled: () -> Unit = {}) {
    private val transport = TypeTransport(endpoint, checkCancelled)
    companion object {
        private val info by lazy { System.getenv("KJS_FIR_BINDINGS")?.let { java.io.File(it).readLines() }.orEmpty() }
        val paths by lazy { info.filter { it.startsWith("a ") }.associate { it.split(" ").let { it[1] to it[2] } } }
        val cli by lazy {
            Inference(System.getenv("KJS_SOCKET") ?: System.getProperty("kjs.socket"),
                packages=info.filter { it.startsWith("p ") }.map { it.drop(2) }.toSet(),
                editorNames=info.filter { it.startsWith("t ") }.associate { it.split(" ").let { it[1] to it[2] } })
        }
    }

    val projection by lazy {
        val input = if (endpoint == null) LanguageInput("",emptyList(),emptyList(),emptyMap(),
            TypePlan(emptyMap(),emptyMap()),editorNames,false)
        else LanguageInput(snapshot.module,snapshot.projections,snapshot.views,snapshot.lowerings,
            snapshot.plan,editorNames,System.getenv("KJS_FIR_BINDINGS")!=null)
        language.create(input,::expand)
    }

    // Export the parsed rule, never a particular call's instantiation. The
    // bridge may declare a signature but never call it in its own module.
    fun exportRule(binding: Binding): TsType? {
        val contract = binding.signature ?: return null
        return snapshot.contracts.computeIfAbsent(contract) {
            request(Query(snapshot.environment, TypeCall(binding, emptyList()), CallSite()), "plan", "")
        }.takeIf { it.kind == "plan" }
    }
    private fun expand(id: String, key: String?): TsType {
        val query = Query(snapshot.environment, TypeCall(Binding(id), emptyList()), CallSite())
        if (key == null) {
            if (snapshot.fallback != "typescript")
                throw InferenceProblem("Nested type needs TypeScript. typescript.fallback is " + snapshot.fallback)
            return request(query, "expand", "")
        }
        if (snapshot.fallback == "error") throw InferenceProblem("Member $key needs TypeScript. typescript.fallback is error")
        if (snapshot.fallback == "dynamic") return TsType("record",id,listOf(field(key,TsType("dynamic"),false)))
        val witness = if (!projection.hasDeclaration(id)) "" else {
            val target = TsType("shape",id)
            ",\"target\":" + target.json() + ",\"rows\":" + projection.reachable(listOf(target))
        }
        return request(query, "member", ",\"member\":" + quote(key) + witness)
    }
    internal val dslScopes by lazy {
        if (endpoint==null) emptyMap() else snapshot.lowerings.values.asSequence()
            .flatMap { it[0].parts.asSequence() }.filter { it.kind=="scope" }
            .map(::DslScope).associateBy { it.id }
    }
    internal val nestedDslIds by lazy {
        dslScopes.values.filter { it.id.isNestedClass }.associate { it.spec.text to it.id }
    }
    internal val samFactories by lazy {
        if (endpoint==null) emptyMap() else buildMap<String,String> {
            for (decl in snapshot.lowerings.values) for (rule in decl[0].parts) if (rule.kind=="sam") {
                val old=put(rule.text,rule.only.text)
                require(old==null || old==rule.only.text) { "Ambiguous SAM adapter for " + rule.text }
            }
        }
    }
    internal fun writer(operation:String) = if(endpoint==null) null else
        snapshot.lowerings[operation]?.get(0)?.parts?.firstOrNull { it.kind=="writer" }?.text

    private val snapshot by lazy { TypeSnapshot(endpoint ?: throw IOException("No TS inference service")) }
    // The same source package / declaration identity is used by FIR and by
    // the IDE's contextual completion. Kotlin aliases never enter the TS key.
    fun importedBinding(pkg: String, name: String): Binding? {
        if (endpoint == null) return null
        return snapshot.imports[pkg]?.let { Binding("$it.$name") }
    }
    private val importSpaces = java.util.concurrent.ConcurrentHashMap<Pair<String,String>,String>()
    fun importLabel(pkg: String, name: String): String = importSpaces[pkg to name]?.takeIf { it.isNotBlank() } ?: pkg

    private val candidates = java.util.concurrent.ConcurrentHashMap<String,List<String>>()
    fun importCandidates(pkg: String): List<String> = candidates.computeIfAbsent(pkg) {
        val query = Query(snapshot.environment, TypeCall(Binding(it), emptyList()), CallSite())
        request(query,"imports","").parts.map { part ->
            importSpaces[pkg to part.text] = part.parts.firstOrNull()?.text.orEmpty()
            part.text
        }
    }
    val exactOptional get() = snapshot.exactOptional
    // Installed by the IDE only. A compiler or an older host uses the original plan.
    internal var liveKeys: (() -> Map<String,String>)? = null
    private data class RequestKey(val call: TypeCall, val carrier: NativeResult?, val renames: Map<String,String>)
    private val cache = Collections.synchronizedMap(object : LinkedHashMap<RequestKey, Outcome>(128, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<RequestKey, Outcome>?) = size > 512
    })
    private val trace = System.getenv("KJS_INFERENCE_TRACE")?.let(::File)

    private fun traceCall(call: TypeCall, site: CallSite, route: String, category: String, micros: Long, why: String) {
        val file = trace ?: return
        val stage = "resolve"
        // Don't persist literal values or source text. Identical calls in the
        // refinement and diagnostic passes share the same trace ID.
        val encoded = buildString {
            TsType("call", call.binding.declaration, listOf(TsType("signature", call.binding.signature.orEmpty()),
                TsType("types", parts = call.typeArguments), TsType("args", parts = call.arguments))).encode(this)
        }
        val bytes = MessageDigest.getInstance("SHA-256").digest(encoded.toByteArray())
        val key = java.util.HexFormat.of().formatHex(bytes, 0, 12)
        file.appendText(listOf(stage, route, call.binding.name, key, category, micros, why, File(site.file).name, site.start)
            .joinToString("\t") { it.toString().replace(Regex("[\\t\\n\\r]"), " ") } + "\n")
    }

    fun checkWrite(expression: FirExpression, expected: TsType, session: FirSession): String? {
        if ((expression.coneTypeOrNull is ConeDynamicType && !expression.isUndefined()) || expression.coneTypeOrNull?.hasError() == true) return null
        val actual = try { projection.argument(expression, false, false, session) }
            catch (e: IllegalArgumentException) { return e.message }
        return checkWriteType(actual,expected)
    }

    fun checkWriteType(actual: TsType, expected: TsType): String? {
        val accepted = try { projection.operations().assignable(actual, expected) }
            catch (e: NoRule) { return "Cannot verify setter: " + e.reason }
        return if (accepted) null else "TS2322 " + (actual.resizeRisk(expected)
            ?: ("Cannot assign " + actual.describe() + " to " + expected.describe()))
    }
    // Completion must never initiate a checker request. A signature not yet
    // observed by FIR simply has no contextual key hints until the next edit.
    fun expectedKeys(binding: Binding, argument: Int, path: List<String>): List<TsType> {
        val plan = if (binding.signature == null) snapshot.plan else {
            val tree = snapshot.rule(binding) ?: snapshot.contracts[binding.signature] ?: return emptyList()
            if (tree.kind != "plan") return emptyList()
            TypePlan.read(tree).copy(exactOptional=exactOptional)
        }
        return projection.expectedKeys(plan,binding,argument,path)
    }

    fun ignoresCallbackResult(binding: Binding, index: Int) = projection.ignoresCallbackResult(binding,index)

    fun resolve(binding: Binding, args: List<FirExpression>, contextual: Boolean = false,
                site: CallSite = CallSite(), typeArguments: List<FirTypeProjection> = emptyList(), session: FirSession? = null,
                pendingReferences: Map<Int,Int> = emptyMap(), carrier: NativeResult? = null): Outcome {
        // A method stub retains Kotlin arity but its TS checker receiver is
        // private to the producer. Never query a consumer with that stale ID.
        if (binding.signature == null && projection.isImported(binding.name.substringBefore('.', "")) &&
            projection.operation(binding.name) == null) {
            return Outcome.Invalid("-1", "KLIB has no portable TS method signature for " + binding.name)
        }
        val values = args.mapIndexed { i, arg ->
            pendingReferences[i]?.let { return@mapIndexed TsType("lambda",it.toString()) }
            try {
                val inner = (arg as? FirSpreadArgumentExpression)?.expression ?: arg
                val type = inner.coneTypeOrNull
                // Only expose fields for this explicitly opted-in JS call. Keep
                // the original Kotlin declaration intact for other receivers.
                val mapped = if (session != null && type != null && !type.isMarkedNullable &&
                    binding.signature?.trimStart()?.startsWith("typeof ") == true)
                    plainData(type,session,external=true)?.takeIf { it.containsExternal() ||
                        (carrier != null && it.kind == "record") } else null
                val value = mapped ?: projection.argumentType(projection.argument(inner, contextual, binding.signature != null, session))
                if (arg is FirSpreadArgumentExpression && arg.isSpread && value.isArray &&
                    (binding.dynamicResult || projection.operation(binding.name)!=null)) unary("spread",value[0]) else value
            }
            catch (e: UnmappedType) {
                // With a single opaque spread (e.g. Array<Pair<*, *>>) only K2
                // knows the element type. Never suppress checks on other args.
                if (binding.dynamicResult && args.size == 1 && arg is FirSpreadArgumentExpression &&
                    arg.isSpread && e.type != null && !e.type.hasError()) return Outcome.Resolved(TsType("dynamic"))
                if (e.type == null || e.type !== arg.coneTypeOrNull || e.type.hasError()) {
                    return Outcome.Invalid(i.toString(), e.message.orEmpty())
                }
                // A type variable can simply be forwarded. The cache stores an
                // argument position, never this session's ConeKotlinType.
                TsType("input", i.toString())
            }
            catch (e: IllegalArgumentException) { return Outcome.Invalid(i.toString(), e.message.orEmpty()) }
        }
        // Generated external declarations can contain K2-only callback result
        // variables. Only explicit arguments on a user signature name TS slots.
        val opaqueCarrier = binding.declaredCarrier != null && values.singleOrNull()?.kind == "input"
        val types = if (opaqueCarrier || binding.signature == null && projection.operation(binding.name)==null) emptyList() else typeArguments.mapNotNull {
            if (it.source?.kind != KtRealSourceElementKind) return@mapNotNull null
            val ref = (it as? FirTypeProjectionWithVariance)?.typeRef as? FirResolvedTypeRef ?: return@mapNotNull null
            try { typed(ref.coneType,session) }
            catch (e: UnmappedType) {
                // A null literal has no payload to inspect. The explicit
                // nullable type can be a Kotlin class still being resolved
                // in another file. Require the same verified carrier contract.
                if (binding.declaredCarrier != null && values.singleOrNull()?.kind=="null" &&
                    ref.coneType.isMarkedNullable && !ref.coneType.hasError())
                    return resolve(TypeCall(binding,listOf(TsType("input","0"))),site,carrier)
                return Outcome.Invalid("-1",e.message.orEmpty())
            }
            catch (e: IllegalArgumentException) { return Outcome.Invalid("-1", e.message.orEmpty()) }
        }
        val result = resolve(TypeCall(binding, values, types), site, carrier)
        if (session != null && result is Outcome.Resolved) {
            session.tsTypesOrNull()?.missingBinary(result.type,projection)?.let {
                return Outcome.Invalid("-1","Kotlin declaration for $it requires the DOM platform library")
            }
        }
        return result
    }

    fun resolve(call: TypeCall, site: CallSite = CallSite(), carrier: NativeResult? = null): Outcome {
        val start = if (trace == null) 0L else System.nanoTime()
        transport.check()
        var route = "cache"
        var why = ""
        val result = try {
            val renames = if (liveKeys!=null && call.binding.signature==null && call.arguments.any { it.kind=="kotlin" })
                liveKeys?.invoke().orEmpty() else emptyMap()
            val key = RequestKey(call, carrier, renames)
            cache[key] ?: run {
                val query = Query(snapshot.environment, call, site)
                val outcome = when {
                    compare -> Outcome.Unsupported("checker comparison")
                    carrier != null -> Outcome.Unsupported("native result declaration identity")
                    else -> local(query,renames)
                }
                val answer = if (outcome is Outcome.Unsupported) {
                    route = snapshot.fallback
                    why = outcome.reason
                    when (route) {
                        "typescript" -> checker(query, carrier)
                        "dynamic" -> Outcome.Resolved(TsType("dynamic"))
                        else -> Outcome.Invalid(outcome.path, "kjs: " + call.binding.name + " needs TypeScript (" + why +
                            "). typescript.fallback is error")
                    }
                } else {
                    route = when {
                        outcome is Outcome.Resolved && outcome.precomputed -> "prepared"
                        outcome is Outcome.Invalid && outcome.projection -> "projection"
                        else -> "local"
                    }
                    outcome
                }
                if (answer !is Outcome.Failure) cache[key] = answer
                answer
            }
        } catch (e: InferenceProblem) {
            Outcome.Failure(e.message.orEmpty())
        } catch (e: IOException) {
            transport.check()
            Outcome.Failure("TS inference service unavailable: " + e.message)
        } catch (e: IllegalArgumentException) {
            Outcome.Failure("Malformed TS snapshot or response: " + e.message)
        }
        if (trace != null) {
            val micros = (System.nanoTime() - start) / 1000
            val category = when (result) {
                is Outcome.Resolved -> result.type.kind
                is Outcome.Invalid -> "invalid"
                is Outcome.Failure -> "failure"
                is Outcome.Unsupported -> "unsupported"
            }
            val source = when {
                result is Outcome.Failure -> "failure"
                route == "cache" -> "cache"
                result is Outcome.Resolved && projection.hasDynamic(result.type) -> "dynamic"
                else -> route
            }
            traceCall(call, site, source, category, micros, why)
        }
        return result
    }

    private fun local(query: Query, renames: Map<String,String>): Outcome {
        val contract = query.call.binding.signature
        if (contract != null && query.call.binding.declaration=="dev.kjs.jsDictionary")
            return projection.dictionary(query.call)
        val operation = projection.operation(query.call.binding.name)
        val plan = if (operation != null) {
            val name = query.call.binding.name
            snapshot.plan.copy(bindings=mapOf(name to TsType("binding",name,operation.parts.drop(1))))
        } else if (contract == null) snapshot.plan.withRenamedKeys(query.call.binding.name,renames) else {
            val tree = snapshot.rule(query.call.binding) ?: snapshot.contracts.computeIfAbsent(contract) {
                request(query, "plan", "")
            }
            if (tree.kind == "invalid") return Outcome.Invalid("-1", tree.text)
            TypePlan.read(tree).copy(exactOptional=exactOptional)
        }
        val declared = query.call.binding.declaredCarrier
        if (declared != null && query.call.arguments.singleOrNull()?.kind == "input" && plan.acceptsOpaqueInput(declared))
            return Outcome.Resolved(declared)
        // Identity of a referenced npm type depends on its declaration symbol,
        // not a matching Kotlin record. Let the checker establish the witness.
        if (contract?.trimStart()?.startsWith("typeof ") == true && query.call.arguments.any {
                it.containsExternal() || it.kind == "shape" && projection.contains(it.text) && projection.row(it.text).containsExternal()
            })
            return Outcome.Unsupported("native type declaration identity")
        val partial = snapshot.fallback == "dynamic"
        return projection.evaluate(query.call,plan,partial,exactOptional)
    }

    private fun checker(query: Query, carrier: NativeResult?): Outcome {
        val call = query.call
        val operation = projection.operation(call.binding.name)
        if (operation != null && projection.isImported(call.binding.name.substringBefore('.')))
            return Outcome.Invalid("-1","The KLIB method needs the original TypeScript declaration for " + operation.text)
        fun opaque(t: TsType): Boolean = t.kind in setOf("input","kotlin") || t.parts.any(::opaque)
        val unknown = call.arguments.indexOfFirst(::opaque)
        if (unknown >= 0) return Outcome.Invalid(unknown.toString(),
            "This Kotlin argument has no structural TS declaration for " + call.binding.name)
        val extra = buildString {
            val receiver = call.binding.name.substringBefore('.', "")
                .takeIf { projection.hasDeclaration(it) }?.let { TsType("shape",it) }
            if (receiver != null) append(",\"target\":" + receiver.json())
            if (carrier != null) {
                append(",\"carrier\":{\"reference\":" + carrier.carrier.application(emptyList()).json())
                append(",\"readonlyKeys\":" + carrier.readonlyKeys + "}")
            }
            if (operation != null) append(",\"action\":" + quote(operation[0].text))
            append(",\"args\":").append(call.arguments.joinToString(",", "[", "]") { it.json() })
            append(",\"types\":").append(call.typeArguments.joinToString(",", "[", "]") { it.json() })
            append(",\"rows\":").append(projection.reachable(call.arguments + call.typeArguments + listOfNotNull(receiver)))
        }
        val response = request(query, "call", extra)
        return when (response.kind) {
            "error" -> Outcome.Invalid(response.only.text, response.text)
            "input" -> Outcome.Resolved(response)
            else -> try { Outcome.Resolved(projection.projectResult(response)) }
                catch (e: NoRule) { Outcome.Invalid(e.path, "Cannot project TS result: " + e.reason) }
        }
    }

    private fun request(query: Query, op: String, extra: String): TsType {
        val binding = query.call.binding
        val packet = buildString {
            append("{\"version\":").append(quote(TYPE_IR_VERSION)).append(",\"op\":").append(quote(op))
            append(",\"environment\":").append(quote(query.environment))
            append(",\"name\":").append(quote(binding.name))
            if (binding.signature != null) append(",\"signature\":").append(quote(binding.signature))
            append(extra).append("}\n")
        }
        val started = if (trace != null && op != "call") System.nanoTime() else 0L
        val result = transport.exchange(packet)
        if (started != 0L) traceCall(query.call, query.site, op, result.kind, (System.nanoTime() - started) / 1000, "")
        return result
    }
}
