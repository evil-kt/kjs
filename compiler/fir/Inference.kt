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
import org.jetbrains.kotlin.fir.resolve.providers.symbolProvider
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
    args.flatMap { (it as? FirVarargArgumentsExpression)?.arguments ?: listOf(it) }

private fun FirExpression.pairElements(): List<FirExpression>? {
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

internal fun TypeProjection.member(arg: FirExpression): TsType? {
    val symbol = arg.propertySymbol() ?: return null
    val name = symbol.rowKeyOrNull() ?: return null
    if (!contains(name)) return null
    return member(name, symbol.name.asString())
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
    val original = arg.coneTypeOrNull
    val type = if (original is ConeIntegerLiteralType) original.getApproximatedType() else original
    if (arg.isUndefined()) return TsType("undefined")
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
    val view = typed(type,session)
    if (arg is FirFunctionCall && view.kind == "shape") {
        val fields = type?.attributes?.get(JsEvidence::class)?.metadata
        if (fields?.kind == "record") return view.copy(parts=listOf(fields))
    }
    return view
}

private class UnmappedType(val type: ConeKotlinType?) :
    IllegalArgumentException("Cannot send argument type $type to TypeScript")

// Keep a local data class nominally. No Kotlin field names are given
// to TS. Its member types are evidence for identity-preserving maps only.
@OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class, org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)
private fun plainData(type: ConeKotlinType, session: FirSession): TsType? {
    val active = mutableSetOf<ClassId>()
    var remaining = 64
    fun visit(t: ConeKotlinType, depth: Int): TsType? {
        if (--remaining < 0 || depth > 8 || t is ConeDynamicType) return null
        val id = t.classId ?: return null
        val name = id.asSingleFqName().asString()
        val result = when (name) {
            "kotlin.String", "kotlin.Int", "kotlin.Double", "kotlin.Boolean" -> return typed(t)
            "kotlin.Array" -> {
                val item = t.typeArguments.singleOrNull() ?: return null
                if (item is ConeKotlinTypeProjectionIn) return null
                val value = visit(item.type ?: return null, depth+1) ?: return null
                unary(if (item is ConeKotlinTypeProjectionOut) "readonlyArray" else "array", value)
            }
            else -> {
                if (id.isLocal || id.isNestedClass || t.typeArguments.isNotEmpty() || !active.add(id)) return null
                if (!name.matches(dataClassName)) return null
                val symbol = session.symbolProvider.getClassLikeSymbolByClassId(id) as? FirRegularClassSymbol ?: return null
                val declaration = symbol.fir
                val status = declaration.status
                if (!declaration.origin.fromSource || !status.isData || status.isExternal ||
                    status.visibility != Visibilities.Public) return null
                // Never trigger a declaration generator during call resolution.
                if (declaration.superTypeRefs.any {
                    (it as? FirResolvedTypeRef)?.coneType?.classId?.asSingleFqName()?.asString() != "kotlin.Any"
                }) return null
                val values = declaration.declarations.filterIsInstance<FirProperty>().map {
                    val field = (it.returnTypeRef as? FirResolvedTypeRef)?.coneType ?: return null
                    visit(field, depth+1) ?: return null
                }.distinct()
                if (values.isEmpty()) return null
                active.remove(id)
                TsType("kotlin", name, values)
            }
        }
        // The caller of plainData applies the outer nullability once.
        return if (depth > 0 && t.isMarkedNullable) unary("nullable",result) else result
    }
    return visit(type,0)
}

private val dataClassName = Regex("[a-zA-Z_][a-zA-Z0-9_]*(\\.[a-zA-Z_][a-zA-Z0-9_]*)*")

internal fun typed(type: ConeKotlinType?, session: FirSession? = null): TsType {
    if (type is ConeDynamicType) return TsType("dynamic")
    val id = type?.classId
    val name = id?.asSingleFqName()?.asString()
    val undefined = type?.attributes?.get(JsUndefined::class)
    val value = when (name) {
        "dev.kjs.jsinfer" -> TsType("shape",type.viewKey() ?: throw UnmappedType(type))
        "kotlin.Array" -> {
            val item = type.typeArguments.singleOrNull()
            val element = item?.type ?: throw IllegalArgumentException("Expected an array with a known element type")
            val tag = type.attributes.get(JsEvidence::class)?.metadata
            TsType(if (item is ConeKotlinTypeProjectionOut) "readonlyArray" else "array",
                parts=listOfNotNull(typed(element,session),tag))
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
            id?.packageFqName?.asString() == LEGACY_PROJECTIONS -> TsType("shape", id.shortClassName.asString())
            name?.startsWith("kotlin.Function") == true && name.removePrefix("kotlin.Function").toIntOrNull() != null ->
                TsType("function", parts = type.typeArguments.map { typed(it.type,session) })
            session != null && type != null -> plainData(type,session) ?: throw UnmappedType(type)
            else -> throw UnmappedType(type)
        }
    }
    if (!type.isMarkedNullable || value.kind in setOf("null", "undefined", "unknown")) return value
    val tag = if (undefined == null) "" else if (undefined.alsoNull) "both" else "undefined"
    return TsType("nullable", tag, listOf(value))
}

// One cache per immutable TS environment. Sessions only exchange value types,
// never FIR nodes, PSI objects or symbols.
internal class Inference(private val endpoint: String?,
                         private val compare: Boolean = System.getenv("KJS_INFERENCE_MODE") == "checker",
                         checkCancelled: () -> Unit = {}) {
    private val transport = TypeTransport(endpoint, checkCancelled)
    companion object {
        val cli by lazy {
            Inference(System.getenv("KJS_SOCKET") ?: System.getProperty("kjs.socket"))
        }
    }

    val projection by lazy {
        if (endpoint == null) TypeProjection(::expand)
        else TypeProjection(::expand,snapshot.module,snapshot.projections)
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
    private val snapshot by lazy { TypeSnapshot(endpoint ?: throw IOException("No TS inference service")) }
    // The same source package / declaration identity is used by FIR and by
    // the IDE's contextual completion. Kotlin aliases never enter the TS key.
    fun importedBinding(pkg: String, name: String): Binding? {
        if (endpoint == null) return null
        return snapshot.imports[pkg]?.let { Binding("$it.$name") }
    }
    private val candidates = java.util.concurrent.ConcurrentHashMap<String,List<String>>()
    fun importCandidates(pkg: String): List<String> = candidates.computeIfAbsent(pkg) {
        val query = Query(snapshot.environment, TypeCall(Binding(it), emptyList()), CallSite())
        request(query,"imports","").parts.map { part -> part.text }
    }
    val exactOptional get() = snapshot.exactOptional
    private val cache = Collections.synchronizedMap(object : LinkedHashMap<TypeCall, Outcome>(128, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<TypeCall, Outcome>?) = size > 512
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
        val accepted = try { TypeOperations(snapshot.plan, projection.rows).assignable(actual, expected) }
            catch (e: NoRule) { return "Cannot verify setter: " + e.reason }
        return if (accepted) null else "TS2322 Cannot assign " + actual.describe() + " to " + expected.describe()
    }
    // Completion must never initiate a checker request. A signature not yet
    // observed by FIR simply has no contextual key hints until the next edit.
    fun expectedKeys(binding: Binding, argument: Int, path: List<String>): List<TsType> {
        val plan = if (binding.signature == null) snapshot.plan else {
            val tree = snapshot.rule(binding) ?: snapshot.contracts[binding.signature] ?: return emptyList()
            if (tree.kind != "plan") return emptyList()
            TypePlan.read(tree)
        }
        val ops = TypeOperations(plan, projection.rows, partial = true)
        val symbol = plan.bindings[if (binding.signature == null) binding.name else "__signature"] ?: return emptyList()
        val views = symbol.parts.mapNotNull { signature ->
            if (signature.kind != "signature") return@mapNotNull null
            val input = signature[1].parts.getOrNull(argument) ?: return@mapNotNull null
            try {
                val formal = input.only
                val constraint = signature[0].parts.find { formal.kind == "param" && it.text == formal.text }
                var value = ops.eval(constraint?.get(0) ?: formal)
                for (key in path) value = ops.record(value).parts.find { it.text == key }?.get(0) ?: return@mapNotNull null
                ops.record(value).parts.filterNot { it.kind=="operator" }
            } catch (_: NoRule) { null }
        }
        return views.distinct().singleOrNull().orEmpty()
    }

    fun resolve(binding: Binding, args: List<FirExpression>, contextual: Boolean = false,
                site: CallSite = CallSite(), typeArguments: List<FirTypeProjection> = emptyList(), session: FirSession? = null): Outcome {
        // A method stub retains Kotlin arity but its TS checker receiver is
        // private to the producer. Never query a consumer with that stale ID.
        if (binding.signature == null && projection.isImported(binding.name.substringBefore('.', ""))) {
            return Outcome.Invalid("-1", "KLIB has no portable TS method signature for " + binding.name)
        }
        val values = args.mapIndexed { i, arg ->
            try { projection.argumentType(projection.argument(arg, contextual, binding.signature != null, session)) }
            catch (e: UnmappedType) {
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
        val types = if (binding.signature == null) emptyList() else typeArguments.mapNotNull {
            if (it.source?.kind != KtRealSourceElementKind) return@mapNotNull null
            val ref = (it as? FirTypeProjectionWithVariance)?.typeRef as? FirResolvedTypeRef ?: return@mapNotNull null
            try { typed(ref.coneType,session) }
            catch (e: IllegalArgumentException) { return Outcome.Invalid("-1", e.message.orEmpty()) }
        }
        return resolve(TypeCall(binding, values, types), site)
    }

    fun resolve(call: TypeCall, site: CallSite = CallSite()): Outcome {
        val start = if (trace == null) 0L else System.nanoTime()
        transport.check()
        var route = "cache"
        var why = ""
        val result = try {
            cache[call] ?: run {
                val query = Query(snapshot.environment, call, site)
                val outcome = if (compare) Outcome.Unsupported("checker comparison") else local(query)
                val answer = if (outcome is Outcome.Unsupported) {
                    route = snapshot.fallback
                    why = outcome.reason
                    when (route) {
                        "typescript" -> checker(query)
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
                if (answer !is Outcome.Failure) cache[call] = answer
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

    private fun local(query: Query): Outcome {
        val contract = query.call.binding.signature
        val plan = if (contract == null) snapshot.plan else {
            val tree = snapshot.rule(query.call.binding) ?: snapshot.contracts.computeIfAbsent(contract) {
                request(query, "plan", "")
            }
            if (tree.kind == "invalid") return Outcome.Invalid("-1", tree.text)
            TypePlan.read(tree)
        }
        val partial = snapshot.fallback == "dynamic"
        return when (val result = LocalCalls(plan, projection.rows, partial, exactOptional).evaluate(query.call)) {
            is Outcome.Resolved -> try {
                if (result.type.kind == "input") result else Outcome.Resolved(projection.projectResult(result.type,partial),result.precomputed)
            }
                catch (e: NoRule) {
                    result.projectionError?.let { Outcome.Invalid("-1",it,projection=true) } ?: Outcome.Unsupported(e.reason, e.path)
                }
            else -> result
        }
    }

    private fun checker(query: Query): Outcome {
        val call = query.call
        fun opaque(t: TsType): Boolean = t.kind in setOf("input","kotlin") || t.parts.any(::opaque)
        val unknown = call.arguments.indexOfFirst(::opaque)
        if (unknown >= 0) return Outcome.Invalid(unknown.toString(),
            "This Kotlin argument has no structural TS declaration for " + call.binding.name)
        val extra = buildString {
            val receiver = call.binding.name.substringBefore('.', "")
                .takeIf { projection.hasDeclaration(it) }?.let { TsType("shape",it) }
            if (receiver != null) append(",\"target\":" + receiver.json())
            append(",\"args\":").append(call.arguments.joinToString(",", "[", "]") { it.json() })
            append(",\"types\":").append(call.typeArguments.joinToString(",", "[", "]") { it.json() })
            append(",\"rows\":").append(projection.reachable(call.arguments + call.typeArguments + listOfNotNull(receiver)))
        }
        val response = request(query, "call", extra)
        return when (response.kind) {
            "error" -> Outcome.Invalid(response.only.text, response.text)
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
