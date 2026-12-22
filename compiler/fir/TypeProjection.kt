package dev.kjs.query

import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

private val identifier = Regex("[A-Za-z_][A-Za-z0-9_]*")
internal val rowKey = Regex("(?:row|lazy|Shape|Deferred)_[a-f0-9]{24}")

// Session-owned structural interning. Checker results and locally reduced types
// share a row key unless a TS brand or callable receiver needs identity.
internal class TypeProjection(private val expand: (String, String?) -> TsType = { id, _ -> error(id) },
                              private val module: String = "", imports: List<TsType> = emptyList()) {
    val rows = ConcurrentHashMap<String, TsType>()
    private val deferred = ConcurrentHashMap.newKeySet<String>()
    private val names = ConcurrentHashMap<TsType, String>()
    private val alternatives = ConcurrentHashMap<String, TsType>()
    private val evidence = ConcurrentHashMap<String, TsType>()
    private val unavailable = ConcurrentHashMap<String, String>()
    private val details = ConcurrentHashMap<Pair<String, String>, TsType>()
    val expandedMemberCount get() = details.size
    private val imported = mutableSetOf<String>()
    init {
        for (type in imports) {
            val id = type.text
            require(rowKey.matches(id) && type[0].kind in setOf("record","opaque") && imported.add(id)) {
                "Invalid or duplicate KLIB projection $id"
            }
            if (type[0].kind == "opaque") {
                unavailable[id] = "KLIB has no portable TS declaration for $id"
                continue
            }
            rows[id] = type[0]
            for (f in type[0].parts) if (f.kind == "pending") {
                unavailable["$id.${f.text}"] = "KLIB has no portable TS declaration for $id.${f.text}"
            }
            type.parts.getOrNull(1)?.let { alternatives[id] = it }
        }
    }

    fun isImported(id: String) = id in imported
    fun owns(id: String) = !isImported(id) && contains(id)

    // Only data needed by a public declaration crosses the module boundary.
    // A checker token/receiver refers to a different Program in the next build.
    fun exported(id: String): TsType {
        require(owns(id)) { "No declaration for KLIB projection $id" }
        // A delayed child may have no solved members. Record that boundary
        // without claiming an empty object has been fully checked.
        val row = rows[id] ?: return TsType("projection",id,listOf(TsType("opaque")))
        fun portable(t: TsType): TsType = when (t.kind) {
            "shape" -> TsType("shape",t.text)
            "array","readonlyArray" -> unary(t.kind,portable(t[0]))
            "record" -> TsType("record",parts=t.parts.map(::portable))
            else -> if (t.parts.isEmpty()) t else t.copy(parts=t.parts.map(::portable))
        }
        val fields = row.parts.map {
            val f = if (it.kind == "pending") details[id to it.text] ?: it else it
            portable(f)
        }
        return TsType("projection",id,listOfNotNull(TsType("record",parts = fields), alternatives[id]?.let(::portable)))
    }

    // Keep the initial literal values on the expression, outside the interned
    // interface. Two calls with different initializers share one mutable row.
    fun projectResult(t: TsType, partial: Boolean = false): TsType {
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
    fun argumentType(view: TsType): TsType = when (view.kind) {
        "shape" -> {
            if (isImported(view.text)) require(rows.containsKey(view.text)) { unavailable.getValue(view.text) }
            alternatives[view.text] ?: evidence[view.text]?.let { view.copy(parts = listOf(it)) } ?: view
        }
        "nullable", "array", "readonlyArray", "function", "list", "pair", "tuple", "readonlyTuple" ->
            view.copy(parts = view.parts.map(::argumentType))
        else -> view
    }

    fun contains(id: String) = rows.containsKey(id) || id in deferred
    fun hasDeclaration(id: String) = !evidence[id]?.text.isNullOrEmpty()
    fun hasDynamic(type: TsType, seen: MutableSet<String> = mutableSetOf()): Boolean = when (type.kind) {
        "dynamic" -> true
        "shape" -> seen.add(type.text) && rows[type.text]?.let { hasDynamic(it, seen) } == true
        else -> type.parts.any { hasDynamic(it, seen) }
    }
    fun failure(id: String, name: String?) = unavailable[id] ?: unavailable["$id.$name"]
    fun member(id: String, name: String): TsType? {
        val entry = row(id).parts.find { it.text == name } ?: return null
        if (entry.kind != "pending") return entry
        if (isImported(id)) return null
        return details.computeIfAbsent(id to name) {
            load(id, name) ?: field(name, TsType("unknown"), false)
        }
    }

    fun indexedField(id: String, key: String?): TsType? {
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

    fun row(id: String): TsType = rows[id] ?: synchronized(this) {
        if (!rows.containsKey(id) && id in deferred) load(id)
        rows[id] ?: TsType("record")
    }

    private fun projectField(f: TsType, partial: Boolean): TsType {
        if (!identifier.matches(f.text)) unsupported("non-identifier key " + f.text)
        if (f.kind == "remoteMethod" || f.kind == "pending") return f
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

    fun project(t: TsType, partial: Boolean = false): TsType = when (t.kind) {
        "instance", "returnView" -> projectRecord(t[0],partial,t[1],onlyIfNeeded=t.kind=="returnView")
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
                TsType("shape", t.text)
            }
        }
        "string", "number", "int", "boolean", "text", "numeric", "bool" -> t.widen()
        "stringPattern" -> TsType("string")
        "shape" -> evidence[t.text]?.let { t.copy(parts = listOf(it)) } ?: t.widen()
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
        "array", "readonlyArray", "nullable" -> t.copy(parts = listOf(project(t[0], partial)) + t.parts.drop(1))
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
    fun reachable(arguments: List<TsType>): String {
        val found = linkedMapOf<String, TsType>()
        fun visit(value: TsType) {
            if (value.kind == "shape") {
                val row = rows[value.text] ?: return
                if (row.text.isNotEmpty() || value.text in found) return
                if (isImported(value.text) && row.parts.any { it.kind == "pending" || it.kind == "remoteMethod" })
                    throw InferenceProblem("KLIB projection ${value.text} requires the original TS declaration for checker fallback")
                val meta = evidence[value.text]
                val named = meta?.parts?.firstOrNull()?.takeIf { it.kind == "ref" && meta.text.isNotEmpty() }
                val wire = when {
                    named == null -> row
                    meta.parts.any { it.kind == "readonlyView" } -> TsType("frozen",meta.text,named.parts)
                    else -> TsType("application",meta.text,named.parts)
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

internal fun kotlinType(t: TsType): String = when (t.kind) {
    "string" -> "String"
    "boolean" -> "Boolean"
    "number" -> "Double"
    "int" -> "Int"
    "void" -> "Unit"
    "callable" -> "kotlin.Function<*>"
    "dynamic" -> "dynamic"
    "unknown" -> "Any?"
    "never" -> "Nothing"
    "null" -> "Nothing?"
    "undefined" -> "@KjsUndefined Nothing?"
    "function" -> t.parts.dropLast(1).joinToString(", ", "((", ") -> ") { kotlinType(it) } + kotlinType(t.parts.last()) + ")"
    "array", "readonlyArray" -> "Array<" + (if (t.kind == "readonlyArray") "out " else "") + kotlinType(t[0]) + ">"
    "nullable" -> {
        val marker = when (t.text) {
            "undefined" -> "@KjsUndefined "
            "both" -> "@KjsNullish "
            else -> ""
        }
        marker + kotlinType(t.only).let { if (it == "dynamic" || it.endsWith('?')) it else "$it?" }
    }
    "shape" -> t.text
    "kotlin" -> t.text.split('.').joinToString(".") { "`$it`" }
    else -> error("Not a projection: " + t.kind)
}
