package dev.kjs.query

import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

private val identifier = Regex("[A-Za-z_][A-Za-z0-9_]*")

// Keep literal initializer keys alongside a string index. Later mutations
// never change the known key set of a view shared by aliases and branches.
internal fun TypeProjection.dictionary(call: TypeCall): Outcome {
    val keys = linkedSetOf<String>()
    val values = mutableListOf<TsType>()
    for ((i,entry) in call.arguments.withIndex()) {
        if (entry.kind!="pair" || entry[0].kind !in setOf("text","string"))
            return Outcome.Invalid(i.toString(),"jsDictionary needs string-keyed pairs")
        val key = entry[0]
        if (key.kind=="text" && key.text !in setOf("get","set") && identifier.matches(key.text)) keys.add(key.text)
        values.add(entry[1].widen())
    }
    val item = call.typeArguments.singleOrNull() ?: values.distinct().singleOrNull()
        ?: return Outcome.Invalid("-1","Specify a single value type for jsDictionary<V>")
    if (item.kind in setOf("input","dynamic","any","unknown","null","undefined","never"))
        return Outcome.Invalid("-1","jsDictionary needs a concrete value type")
    val missing = if (item.kind=="nullable") item.copy(text="both") else TsType("nullable","undefined",listOf(item))
    fun operator(name: String, vararg args: TsType) =
        TsType("operator", name, listOf(TsType("function",parts=args.toList())))
    val fields = keys.map { TsType("var",it,listOf(item)) } + listOf(
        operator("get",TsType("string"),missing),
        operator("set",TsType("string"),item,TsType("void")))
    return try { Outcome.Resolved(project(TsType("record",parts=fields))) }
    catch (e: NoRule) { Outcome.Invalid("-1","Cannot project jsDictionary value: "+e.reason) }
}
internal val rowKey = Regex("(?:row|lazy|Shape|Deferred)_[a-f0-9]{24}")

internal class ProjectLanguage : LanguageRuntime {
    override val abi get() = LANGUAGE_ABI
    override val typeIr get() = TYPE_IR_VERSION
    override fun create(input: LanguageInput, expand: (String, String?) -> TsType): TypeProjection = with(input) {
        LocalProjection(expand,module,imports,bindings,lowerings,plan,editorNames,fullArity)
    }
}

// Convenience for standalone tests with no snapshot.
internal fun TypeProjection(): TypeProjection = LocalProjection()

// Session-owned structural interning. Checker results and locally reduced types
// share a row key unless a TS brand or callable receiver needs identity.
internal class LocalProjection(private val expand: (String, String?) -> TsType = { id, _ -> error(id) },
                              private val module: String = "", imports: List<TsType> = emptyList(),
                              bindings: List<TsType> = emptyList(), lowerings: Map<String,TsType> = emptyMap(),
                              override val plan: TypePlan = TypePlan(emptyMap(),emptyMap()),
                              override val editorNames:Map<String,String> = emptyMap(),
                              override val fullArity:Boolean = false) : TypeProjection {
    override val named = NamedTypes(plan,this)
    override val rows = ConcurrentHashMap<String, TsType>()
    // Syntax hints are not part of the type or its members.
    override val diagnosticOutlines = ConcurrentHashMap<String,TsType>()
    private val deferred = ConcurrentHashMap.newKeySet<String>()
    private val names = ConcurrentHashMap<TsType, String>()
    private val alternatives = ConcurrentHashMap<String, TsType>()
    private val evidence = ConcurrentHashMap<String, TsType>()
    private val unavailable = ConcurrentHashMap<String, String>()
    private val details = ConcurrentHashMap<Pair<String, String>, TsType>()
    override val expandedMemberCount get() = details.size
    private val imported = mutableSetOf<String>()
    private val calls = mutableMapOf<String,List<KotlinBinding>>()
    override val bindingRecords by lazy { BindingRecords(calls.values.flatten()) }
    override fun invocation(id: String) = calls[id]
    override fun operation(name: String): TsType? {
        val id = name.substringBefore('.')
        if (!rowKey.matches(id) || !contains(id)) return null
        return row(id).parts.find { it.kind == "operation" && it.text == name.substringAfter('.') }
    }
    override val hasBindings get() = calls.isNotEmpty()
    init {
        // Share equal immutable records, while retaining each module's
        // identity, evidence, callable signatures and reference ownership.
        val records = mutableMapOf<TsType,TsType>()
        for ((pos, type) in (imports + bindings).withIndex()) {
            val id = type.text
            require(rowKey.matches(id) && type[0].kind in setOf("record","opaque","reference") && !rows.containsKey(id) && id !in imported) {
                "Invalid or duplicate KLIB projection $id"
            }
            if (pos < imports.size) imported.add(id)
            if (type[0].kind == "opaque") {
                unavailable[id] = "KLIB has no portable TS declaration for $id"
                continue
            }
            // Producer KLIBs already contain projected rows. A plugin can
            // contribute an unprojected record with nested structural values.
            if (pos < imports.size) {
                if (type[0].kind=="record") rows[id] = records.getOrPut(type[0]) { type[0] }
            } else projectRecord(type[0].copy(text=id),partial=false)
            for (f in type[0].parts) if (f.kind == "pending" && f.parts.getOrNull(1)?.kind != "localField") {
                unavailable["$id.${f.text}"] = "KLIB has no portable TS declaration for $id.${f.text}"
            }
            for (child in type.parts.drop(1)) {
                if (child.kind == "application") {
                    named.restore(id,child)
                    evidence[id] = TsType("evidence",parts=listOf(
                        TsType("namedRef",child.text,child[1].parts),
                        TsType("ref",child[0][1].text,child[1].parts)
                    ) + child.parts.drop(2))
                } else if (child.kind == "invoke") {
                    val binding = KotlinBinding(child,lowerings[child.text])
                    calls[id] = calls[id].orEmpty()+binding
                    if (calls.getValue(id).none { it.target!=null }) unavailable["$id.invoke"] = "Missing kjs plugin for " + child.text
                    else unavailable.remove("$id.invoke")
                } else alternatives[id] = child
            }
        }
    }

    override fun operations(): TypeRules = TypeOperations(plan,rows)
    override fun evaluate(call: TypeCall, plan: TypePlan, partial: Boolean, exactOptional: Boolean): Outcome {
        return when (val result = LocalCalls(plan, rows, partial, exactOptional).evaluate(call)) {
            is Outcome.Resolved -> try {
                if (result.type.kind == "input") result else Outcome.Resolved(
                    projectResult(result.type,partial,call.binding.dynamicResult),result.precomputed)
            } catch (e: NoRule) {
                result.projectionError?.let { Outcome.Invalid("-1",it,projection=true) } ?: Outcome.Unsupported(e.reason, e.path)
            }
            else -> result
        }
    }

    override fun expectedKeys(plan: TypePlan, binding: Binding, argument: Int, path: List<String>): List<TsType> {
        val ops = TypeOperations(plan, rows, partial = true)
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

    override fun ignoresCallbackResult(binding: Binding, index: Int): Boolean {
        if (binding.signature != null) return false
        val signatures = operation(binding.name)?.parts?.drop(1) ?:
            plan.bindings[binding.name]?.parts ?: return false
        return signatures.isNotEmpty() && signatures.all { signature ->
            val param = signature.parts.getOrNull(1)?.parts?.getOrNull(index) ?: return@all false
            try {
                val fn = plan.head(param.only)
                fn.kind=="fn" && plan.head(fn[1]).kind=="void"
            } catch (_: NoRule) { false }
        }
    }

    override fun isImported(id: String) = id in imported
    override fun owns(id: String) = !isImported(id) && contains(id)

    // Only data needed by a public declaration crosses the module boundary.
    // A checker token/receiver refers to a different Program in the next build.
    override fun exported(id: String, defer: Boolean): TsType {
        require(owns(id)) { "No declaration for KLIB projection $id" }
        // A delayed child may have no solved members. Record that boundary
        // without claiming an empty object has been fully checked.
        if (defer && named.knows(id)) {
            val app = named.describe(id,null)
            if (app != null) return TsType("projection",id,listOf(TsType("reference"),app))
        }
        if (named.knows(id)) row(id)
        val row = rows[id] ?: return TsType("projection",id,listOf(TsType("opaque")))
        fun portable(t: TsType): TsType = when (t.kind) {
            "shape" -> TsType("shape",t.text)
            "array","readonlyArray" -> unary(t.kind,portable(t[0]))
            "record" -> TsType("record",parts=t.parts.map(::portable))
            else -> if (t.parts.isEmpty()) t else t.copy(parts=t.parts.map(::portable))
        }
        // A shallow checker result can still have a fully described
        // method in the plan. Freeze that overload set, never the token
        // addressing the live producer-side checker.
        fun complete(type: TsType): Boolean = type.kind !in setOf("unsupported","remoteMethod","pending","deferred") &&
            type.parts.all(::complete)
        val fields = row.parts.map {
            val f = if (it.kind == "pending") details[id to it.text] ?: it else it
            val signatures = if (f.kind=="remoteMethod") plan.bindings["$id.${f.text}"]?.parts else null
            if (!signatures.isNullOrEmpty() && signatures.all { s -> s.kind=="signature" && complete(s) })
                portable(TsType("operation",f.text,listOf(TsType("action","method"))+signatures))
            else portable(f)
        }
        return TsType("projection",id,listOfNotNull(TsType("record",parts = fields),
            alternatives[id]?.let(::portable),named.describe(id,evidence[id])?.let(::portable)) + calls[id].orEmpty().map { it.contract })
    }

    // Keep the initial literal values on the expression, outside the interned
    // interface. Two calls with different initializers share one mutable row.
    override fun projectResult(t: TsType, partial: Boolean, dynamicResult: Boolean): TsType {
        // A successful call may produce JS keys with no Kotlin member name.
        if (dynamicResult && t.kind == "record" && t.parts.any { !identifier.matches(it.text) }) return TsType("dynamic")
        val view = project(t,partial)
        if (t.kind != "record" || t.text.isNotEmpty() || view.kind != "shape") return view
        val literals = t.parts.filter { f ->
            !f.optional && f.parts.size == 1 && f[0].kind in setOf("text","bool","int","numeric") && f[0].text.isNotEmpty()
        }
        if (literals.isEmpty()) return view
        val fields = literals.associateBy { it.text }
        val row = rows.getValue(view.text)
        val initial = row.copy(parts=row.parts.map { fields[it.text] ?: it })
        return view.copy(parts=listOf(initial))
    }

    // FIR sees the common surface of a union. Passing the value to a later
    // generic must recover its actual alternatives, including literal tags.
    override fun argumentType(view: TsType): TsType = when (view.kind) {
        "shape" -> {
            if (!rows.containsKey(view.text) && named.knows(view.text)) row(view.text)
            if (isImported(view.text)) require(rows.containsKey(view.text)) { unavailable.getValue(view.text) }
            alternatives[view.text] ?: evidence[view.text]?.let { view.copy(parts = listOf(it)) } ?: view
        }
        "nullable", "array", "readonlyArray", "promise", "promiseLike", "asyncIterable", "iterable", "iterator", "iterableIterator", "jsMap", "readonlyMap", "jsSet", "readonlySet",
        "function", "list", "pair", "tuple", "readonlyTuple" ->
            view.copy(parts = view.parts.map(::argumentType))
        else -> view
    }

    override fun contains(id: String) = rows.containsKey(id) || id in deferred || named.knows(id)
    override fun hasDeclaration(id: String) = !evidence[id]?.text.isNullOrEmpty() || named.checkerTarget(id) != null
    override fun hasDynamic(type: TsType, seen: MutableSet<String>): Boolean = when (type.kind) {
        "dynamic" -> true
        "shape" -> seen.add(type.text) && rows[type.text]?.let { hasDynamic(it, seen) } == true
        else -> type.parts.any { hasDynamic(it, seen) }
    }
    override fun failure(id: String, name: String?) = unavailable[id] ?: unavailable["$id.$name"]
    override fun member(id: String, name: String): TsType? {
        val entry = row(id).parts.find { it.text == name } ?: return null
        if (entry.kind != "pending") return entry
        val expression = entry.parts.getOrNull(1)?.takeIf { it.kind=="localField" }?.only
        if (isImported(id) && expression==null) return null
        return details.computeIfAbsent(id to name) {
            if (expression!=null) try {
                val actual = named.field(expression)
                if (actual.kind!="pending") return@computeIfAbsent projectField(actual,false)
            } catch (_: NoRule) { /* apply this environment's fallback policy */ }
            if (isImported(id)) {
                unavailable["$id.$name"] = "KLIB has no portable TS declaration for $name"
                field(name, TsType("unknown"), false)
            } else load(id, name) ?: field(name, TsType("unknown"), false)
        }
    }

    override fun indexedField(id: String, key: String?): TsType? {
        if (key == null) return null
        return member(id,key)?.takeUnless { it.kind == "operator" || it.kind == "remoteMethod" }
    }

    private fun load(id: String, name: String? = null): TsType? {
        val key = if (name == null) id else "$id.$name"
        val issue = try {
            val result = expand(id, name)
            require(result.kind == "record" && result.text == id)
            val projected = if (name == null) project(result) else {
                require(result.parts.singleOrNull()?.text == name)
                projectField(result.only, false)
            }
            unavailable.remove(key)
            return projected
        } catch (e: IOException) {
            e.message ?: "TS worker unavailable"
        } catch (e: NoRule) {
            e.reason
        } catch (e: IllegalArgumentException) {
            "Malformed deferred type: " + e.message
        }
        // The access checker reports this at the use site.
        unavailable[key] = issue
        return null
    }

    override fun row(id: String): TsType = rows[id] ?: synchronized(this) {
        if (!rows.containsKey(id) && named.knows(id) && !unavailable.containsKey(id)) {
            try { named.materialize(id) }
            catch (e: NoRule) { unavailable[id] = e.reason }
        }
        if (!rows.containsKey(id) && id in deferred) load(id)
        rows[id] ?: TsType("record")
    }

    fun registerNamed(id: String, record: TsType, metadata: TsType?) {
        if (metadata != null) evidence[id] = metadata
        val projected = record.copy(text="",parts=record.parts.sortedBy { it.text }.map { f ->
            try { projectField(f,false) } catch (e: NoRule) {
                TsType("pending",f.text,listOf(TsType("hint",e.reason)))
            }
        })
        rows.putIfAbsent(id,projected)
    }

    private fun projectField(f: TsType, partial: Boolean): TsType {
        if (!identifier.matches(f.text)) unsupported("non-identifier key " + f.text)
        if (f.kind in setOf("operation","remoteMethod","pending")) return f
        if (f.kind=="operator") return operator(f,partial)
        val member = try { project(f[0], partial) } catch (e: NoRule) {
            if (partial) TsType("dynamic") else throw e
        }
        val write = f.parts.getOrNull(1)?.let { w -> union(w.members.map { project(it, partial) }) }
        return f.copy(parts = listOfNotNull(member, write?.takeUnless { it == member }))
    }

    private fun operator(f: TsType, partial: Boolean): TsType {
        val signature = f[0]
        val args = mutableListOf<TsType>()
        var rest = false
        when (signature.kind) {
            "fn" -> for (p in signature[0].parts) when {
                p.kind=="required" -> args.add(p.only)
                p.kind=="rest" && p.only.isArray -> {
                    rest = true
                    args.add(p.only[0])
                }
                else -> unsupported("optional or tuple-rest JS operator")
            }
            "variadic","function","optionalFunction" -> {
                args.addAll(signature.parts.dropLast(1))
                rest = signature.kind=="variadic" || signature.text=="rest"
            }
            else -> unsupported("invalid JS operator signature")
        }
        val checks = args.mapIndexedNotNull { i, v ->
            if (v.members.isNotEmpty() && v.members.all { it.kind in setOf("text","numeric","bool") })
                TsType("literal",i.toString(),listOf(v)) else null
        }
        val arity = when {
            rest -> "rest"
            signature.kind=="optionalFunction" -> signature.text
            else -> ""
        }
        val projected = TsType("function",arity,
            (args + signature.parts.last()).map { project(it,partial) })
        return f.copy(parts=listOf(projected)+checks+f.parts.drop(1))
    }

    private fun nullable(view: TsType, members: List<TsType>): TsType {
        val undef = members.any { it.kind == "undefined" }
        val kind = if (!undef) "" else if (members.any { it.kind == "null" }) "both" else "undefined"
        return TsType("nullable",kind,listOf(view))
    }

    private fun projectRecord(row: TsType, partial: Boolean, metadata: TsType? = null, onlyIfNeeded: Boolean = false): TsType {
        if (row.kind != "record") unsupported("unrepresentable instance")
        val named = row.text.isNotEmpty() || !metadata?.text.isNullOrEmpty()
        val fields = row.parts.sortedBy { it.text }.map { f ->
            try { projectField(f,partial) }
            catch (e: NoRule) {
                if (f.kind=="operator" || !named || !identifier.matches(f.text) || e.reason.contains("budget")) throw e
                TsType("pending",f.text,listOf(TsType("hint","TS")))
            }
        }
        if (fields.map { it.text }.distinct().size != fields.size) unsupported("duplicate property")
        val pending = fields.any { it.kind == "pending" }
        if (pending && row.text.isEmpty() && !named) unsupported("no TS member witness")
        if (pending && row.text.isEmpty() && fields.all { it.kind == "pending" }) unsupported("no directly usable member")
        val identity = if (onlyIfNeeded && !pending && fields.none { it.kind=="operator" }) null else metadata
        return intern(row.copy(parts=fields),metadata=identity)
    }

    override fun project(t: TsType, partial: Boolean): TsType = when (t.kind) {
        "namedRef" -> TsType("shape",named.application(t))
        "instance", "returnView" -> {
            val key = t[1].parts.firstOrNull()?.takeIf { it.kind=="namedRef" }
            if (key == null) projectRecord(t[0],partial,t[1],onlyIfNeeded=t.kind=="returnView")
            else {
                val id = named.application(key)
                if (!rows.containsKey(id)) registerNamed(id,t[0],t[1])
                TsType("shape",id,listOf(t[1]))
            }
        }
        "context", "function" -> t.copy(parts = t.parts.map { project(it, partial) })
        "inputs" -> t.copy(parts = t.parts.map { input ->
            val slots = input.members.filter { it.kind == "callbackResult" }
            when {
                slots.isEmpty() -> project(input,partial)
                input.kind == "callbackResult" -> input
                slots.size != 1 || input.members.any { it.kind !in setOf("callbackResult","null","undefined") } ->
                    unsupported("dependent callback union")
                else -> nullable(slots.single(),input.members)
            }
        })
        "fn" -> if (t[0].parts.any { it.kind=="rest" ||
            it.only.members.any { m -> m.kind in setOf("text","numeric","bool") } }) {
            projectRecord(TsType("record",parts=listOf(TsType("operator","invoke",listOf(t)))),partial)
        } else TsType("function", parts = t[0].parts.map {
            if (it.kind != "required") unsupported("optional function parameter")
            project(it.only, partial)
        } + project(t[1], partial))
        "deferred" -> {
            require(rowKey.matches(t.text))
            if (partial) TsType("dynamic") else {
                deferred.add(t.text)
                t.parts.singleOrNull()?.takeIf { it.kind=="preview" }?.let { diagnosticOutlines[t.text] = it }
                TsType("shape", t.text)
            }
        }
        "binary" -> t
        "string", "number", "int", "boolean", "text", "numeric", "bool" -> t.widen()
        "stringPattern" -> TsType("string")
        "shape" -> evidence[t.text]?.let { t.copy(parts = listOf(it)) } ?: t.widen()
        "externalType" -> t.copy(parts = t.parts.take(2) + t.parts.drop(2).map { project(it,partial) })
        "void", "dynamic", "unknown", "never", "null", "undefined", "kotlin", "callable" -> t
        "any" -> TsType("dynamic")
        "list" -> {
            if (t.parts.isEmpty()) unsupported("array without element evidence")
            unary("array", project(union(t.parts), partial))
        }
        "tuple", "readonlyTuple", "pair" -> {
            if (t.parts.isEmpty()) unsupported("empty tuple")
            unary("readonlyArray", project(union(t.parts), partial))
        }
        "promise","promiseLike","asyncIterable","iterable","iterator","iterableIterator" -> unary(t.kind,project(t.only,partial))
        "array", "readonlyArray", "nullable" -> t.copy(parts = listOf(project(t[0], partial)) + t.parts.drop(1))
        "jsMap", "readonlyMap", "jsSet", "readonlySet" -> {
            if (t.parts.size != if (t.kind.endsWith("Map")) 2 else 1) unsupported("collection arity")
            t.copy(parts=t.parts.map { project(it,partial) })
        }
        "union" -> if (t.parts.distinct().size == 1) project(t.parts.first(), partial) else {
            val present = t.parts.filterNot { it.kind == "null" || it.kind == "undefined" }
            val distinct = present.map { project(it, partial) }.distinct()
            val view = when {
                distinct.isEmpty() -> TsType("never")
                present.size > 1 && present.all { it.kind == "record" } ->
                    common(distinct, partial, union(present))
                distinct.size == 1 -> distinct.single()
                distinct.all { it.kind == "shape" } -> common(distinct, partial)
                distinct.all { it.kind == "int" || it.kind == "number" } -> TsType("number")
                else -> unsupported("heterogeneous union " + t.describe())
            }
            if (present.size == t.parts.size || view.kind == "dynamic") view else nullable(view,t.parts)
        }
        "record" -> projectRecord(t,partial)
        else -> unsupported("cannot project " + t.kind)
    }

    private fun common(values: List<TsType>, partial: Boolean, original: TsType? = null): TsType {
        // Two independently built libraries may use different local row IDs
        // for the same operation. Reuse the common signature, never a value.
        val first = values.first()
        val contract = calls[first.text]?.map { it.contract }
        if (contract != null && values.all { calls[it.text]?.map { binding -> binding.contract } == contract && rows[it.text] == rows[first.text] })
            return first
        val variants = values.map { rows[it.text]?.parts?.associateBy { f -> f.text } ?: unsupported("unknown union member") }
        val keys = variants.map { it.keys.toSet() }.reduce { a, b -> a intersect b }
        val fields = keys.map { name ->
            val members = variants.map { it.getValue(name) }
            if (members.any { it.kind == "remoteMethod" }) unsupported("union of methods")
            if (members.any { it.kind == "operator" }) {
                if (members.distinct().size != 1) unsupported("union of JS operators")
                return@map members.first()
            }
            val read = try { project(union(members.map { it[0] }), partial) }
                catch (_: NoRule) { TsType("unknown") }
            val variantsAgree = original?.members?.map { item ->
                item.parts.first { it.text == name }[0]
            }?.distinct()?.size?.let { it == 1 } ?: true
            field(name, read, variantsAgree && members.all { it.writable && it.writeType() == read }, members.any { it.optional })
        }
        return intern(TsType("record", parts = fields), original)
    }

    private fun intern(row: TsType, original: TsType? = null, metadata: TsType? = null): TsType {
        val key = when {
            metadata != null -> TsType("named",parts = listOf(row,metadata))
            original != null -> TsType("variants", parts = listOf(row, original))
            else -> row
        }
        val id = names.computeIfAbsent(key) {
            row.text.ifEmpty {
                // Use module-local identities so independent producers can
                // share the classifier without merging their declaration tables.
                val data = buildString {
                    if (module.isNotEmpty()) append(module).append('\u0000')
                    key.encode(this)
                }
                val bytes = MessageDigest.getInstance("SHA-256").digest(data.toByteArray())
                "row_" + java.util.HexFormat.of().formatHex(bytes, 0, 12)
            }
        }
        require(rowKey.matches(id)) { "Bad projection id" }
        val previous = rows.putIfAbsent(id, row)
        require(previous == null || previous == row) { "Conflicting shape $id" }
        if (original != null) alternatives[id] = original
        if (metadata != null) evidence[id] = metadata
        return TsType("shape", id, listOfNotNull(metadata))
    }

    // For fallback only, send the reachable local rows once per request. Native
    // checker rows retain their origin in the worker and travel by ID.
    override fun reachable(arguments: List<TsType>): String {
        val found = linkedMapOf<String, TsType>()
        fun visit(value: TsType) {
            if (value.kind == "shape") {
                val row = rows[value.text] ?: return
                if (row.text.isNotEmpty() || value.text in found) return
                if (isImported(value.text) && row.parts.any { it.kind == "pending" || it.kind == "remoteMethod" })
                    throw InferenceProblem("KLIB projection ${value.text} requires the original TS declaration for checker fallback")
                val meta = evidence[value.text]
                val application = meta?.parts?.firstOrNull()?.takeIf { it.kind == "ref" && meta.text.isNotEmpty() }
                val wire = named.checkerTarget(value.text) ?: when {
                    application == null -> row
                    meta.parts.any { it.kind == "readonlyView" } -> TsType("frozen",meta.text,application.parts)
                    else -> TsType("application",meta.text,application.parts)
                }
                found[value.text] = wire
                visit(wire)
            } else value.parts.forEach(::visit)
        }
        arguments.forEach(::visit)
        return found.entries.joinToString(",", "[", "]") { "[" + quote(it.key) + "," + it.value.json() + "]" }
    }

}

internal fun TsType.arities(): IntRange {
    val count = parts.size-1
    val min = text.toIntOrNull() ?: count
    require(min in 0..count && count-min<=12)
    return min..count
}

internal fun TsType.readType(): TsType = when {
    !optional || this[0].kind == "dynamic" -> this[0]
    this[0].kind == "nullable" -> this[0].copy(text = if (this[0].text == "undefined") "undefined" else "both")
    else -> TsType("nullable", "undefined", listOf(this[0]))
}
internal fun TsType.writeType(exactOptional: Boolean = false): TsType = parts.getOrNull(1) ?:
    if (optional && exactOptional) this[0] else readType()
