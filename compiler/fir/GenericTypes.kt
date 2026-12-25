package dev.kjs.query

// A materialized record is the Kotlin-visible part. Keep declaration arguments
// and symbol keys as evidence for the next call (including an inherited base).
// No compiler symbol or TS Program object is retained in this description.
internal val TsType.evidence: TsType? get() = when (kind) {
    "instance" -> this[1]
    "shape" -> parts.firstOrNull { it.kind == "evidence" }
    "array", "readonlyArray" -> parts.getOrNull(1)
    else -> null
}
internal val TsType.surface: TsType get() = if (kind == "instance") this[0] else this
internal val TsType.isObjectValue get() = surface.kind in setOf("record", "shape")
internal val TsType.isFunction get() = kind == "function" || kind == "fn" || kind == "lambda"
internal val TsType.isSequence get() = isArray || isTuple || kind == "list" || kind == "spreadTuple"
internal fun TsType.optionalBrand() = kind == "optionalBrand" || kind == "privateBrand"
internal fun TsType.application(id: String): TsType? = evidence?.parts?.find { it.kind == "ref" && it.text == id }

internal fun instance(surface: TsType, path: String, evidence: List<TsType>): TsType {
    if (evidence.isEmpty()) return surface
    return TsType("instance", parts = listOf(surface, TsType("evidence", path, evidence.distinct())))
}

// A return-type witness is safe only for a single public signature and
// concrete arguments. It is discarded for a fully representable plain row.
internal fun returnEvidence(target: String, vars: Vars): TsType {
    val name = "return:" + target
    return TsType("evidence",name,listOf(TsType("ref",name,vars.values.toList())))
}

// Expand only the head of an alias for candidate selection and callback
// inference. Keep conditional arms, member types and generic arguments symbolic.
internal fun TypePlan.substitute(t: TsType, vars: Vars): TsType {
    if (vars.isEmpty()) return t
    if (t.kind == "param") return vars[t.text] ?: t
    if (t.parts.isEmpty()) return t
    return t.copy(parts = t.parts.mapIndexed { i, child ->
        val scope = when {
            t.kind == "map" && i > 0 -> vars - t.text
            t.kind == "signature" -> vars - t[0].parts.map { it.text }.toSet()
            else -> vars
        }
        substitute(child, scope)
    })
}

// Fill omitted arguments before comparing applications. A bare Box with
// T = string must not accept a Box<number> just because its head matches.
internal fun TypePlan.argumentsOf(t: TsType): Vars {
    val decl = declarations[t.text] ?: unsupported("unknown type reference")
    if (t.parts.size > decl[0].parts.size) unsupported("unexpected type argument")
    val vars = linkedMapOf<String, TsType>()
    for ((i, p) in decl[0].parts.withIndex()) {
        val arg = t.parts.getOrNull(i) ?: p[1].takeUnless { it == TsType.missing }?.let { substitute(it, vars) }
            ?: unsupported("missing type argument")
        vars[p.text] = arg
    }
    return vars
}

internal fun TypePlan.body(t: TsType): TsType {
    val vars = argumentsOf(t)
    return substitute(declarations.getValue(t.text)[1], vars)
}

internal fun TypePlan.head(t: TsType): TsType {
    var value = t
    repeat(16) {
        if (value.kind != "ref") return value
        val decl = declarations[value.text] ?: return value
        if (decl[1].kind == "record" && decl[1].parts.any { it.kind == "operator" }) return value
        if (!decl[1].isContainer && !decl[1].isHashCollection && decl[1].kind !in setOf("ref", "record", "fn", "union", "param", "array", "readonlyArray")) return value
        value = body(value)
    }
    unsupported("alias expansion budget")
}

internal fun TsType.parameter(name: String): Boolean = when (kind) {
    "param" -> text == name
    else -> parts.any { it.parameter(name) }
}

// Invert only a direct {[P in keyof T]: T[P]} over a known mutable row.
// With a second {[P in K]: V} (K extends keyof T), TS infers the key set
// and unknown slots for T. Do not manufacture values from the defaults.
internal fun TypePlan.reverseMap(formal: TsType, actual: TsType, generics: List<TsType>, ops: TypeOperations): Vars {
    if (generics.isEmpty() || !actual.isObjectValue || actual.evidence != null) return emptyMap()
    fun expand(t: TsType): TsType {
        var current = t
        repeat(6) {
            if (current.kind!="ref" || declarations[current.text]?.get(1)?.kind !in
                setOf("ref","map","intersection")) return current
            current = body(current)
        }
        return current
    }
    val outer = expand(formal)
    val parts = if (outer.kind=="intersection") outer.parts.map(::expand) else listOf(outer)
    if (parts.size !in 1..2 || parts.any { it.kind!="map" || it[1]!=TsType.missing }) return emptyMap()
    val identity = parts.singleOrNull { it[0].kind=="keys" && it[0].only.kind=="param" &&
        it[2].kind=="index" && it[2][0]==it[0].only && it[2][1]==TsType("param",it.text) &&
        it[3].text in setOf("==","+=") } ?: return emptyMap()
    val name = identity[0].only.text
    if (generics.none { it.text==name && it[0]==TsType.missing }) return emptyMap()
    val row = ops.record(actual)
    if (row.text.isNotEmpty() || row.parts.isEmpty() || row.parts.any { it.kind!="var" || it.parts.size!=1 }) return emptyMap()
    if (parts.size==1) return mapOf(name to actual.widen())
    val keys = parts.first { it != identity }
    if (keys[0].kind!="param" || keys[2].kind !in setOf("string","boolean","number") ||
        keys[3].text[1]=='+' || generics.none { it.text==keys[0].text && it[0]==identity[0] })
        return emptyMap()
    val fields = row.parts.map { field(it.text,TsType("unknown"),true) }
    return mapOf(name to TsType("record",parts=fields),
        keys[0].text to union(fields.map { TsType("text",it.text) }))
}

private fun TypePlan.branded(t: TsType, depth: Int = 0): Boolean {
    if (depth > 10) return false
    return when (t.kind) {
        "tagged" -> t.parts.any { it.kind == "brand" }
        "ref" -> declarations[t.text]?.get(1)?.let { branded(it,depth + 1) } == true
        "intersection", "extends" -> t.parts.any { branded(it,depth + 1) }
        else -> false
    }
}

internal fun TypePlan.missingBrand(t: TsType, actual: TsType, depth: Int = 0): Boolean {
    if (depth >= 12) return false
    return when(t.kind) {
        "ref" -> declarations[t.text]?.get(1)?.let { missingBrand(it, actual, depth + 1) } == true
        "tagged" -> t.parts.drop(1).any { it.kind == "brand" && it !in actual.evidence?.parts.orEmpty() }
        "intersection", "extends" -> t.parts.any { missingBrand(it, actual, depth + 1) }
        else -> false
    }
}

internal fun TypePlan.arrayConstraint(t: TsType): Boolean {
    val outer = head(t)
    if (outer.isArray || outer.isTuple) return true
    if (outer.kind != "ref") return false
    val mapped = body(outer)
    if (mapped.kind != "map" || mapped[0].kind != "keys" || mapped[1] != TsType.missing) return false
    val target = head(mapped[0].only)
    return target.isArray || target.isTuple
}

// Reject array-only overloads before opening rest tuples or mapping elements.
internal fun TypePlan.requiresSequence(t: TsType, params: List<TsType>): Boolean = when {
    t.kind == "union" -> t.parts.all { requiresSequence(it,params) }
    t.kind == "param" -> params.find { it.text == t.text }?.let { arrayConstraint(it[0]) } == true
    else -> t.isSequence
}

// Checking an options bag needs its supplied and required fields only. An
// omitted optional callback may reference a very large recursive object.
private fun TypePlan.parameterRecord(t: TsType, depth: Int = 0): TsType? {
    if (depth >= 12) return null
    return when (t.kind) {
        "record" -> t
        "ref" -> if (declarations[t.text]?.get(1)?.kind in setOf("record","extends"))
            parameterRecord(body(t), depth+1) else null
        "extends" -> {
            if (t.parts.size != 2) return null
            val fields = t.parts.flatMap { parameterRecord(it,depth+1)?.parts ?: return null }
            TsType("record", parts = fields.associateBy { it.text }.values.toList())
        }
        else -> null
    }
}

// TypeScript can infer a candidate from the *visible* part of a wrapper
// before checking its symbol keys. An object with only { item: string }
// can therefore cause T | Box<T> to infer string and then reject the call.
private fun TypePlan.readSlots(t: TsType, variable: TsType, depth: Int = 0): List<TsType> {
    if (depth > 12) unsupported("wrapper inference budget")
    return when (t.kind) {
        "ref" -> readSlots(body(t),variable,depth+1)
        "extends","intersection" -> t.parts.flatMap { readSlots(it,variable,depth+1) }
        "tagged" -> readSlots(t[0],variable,depth+1)
        "record" -> t.parts.filter { !it.optional && it[0] == variable }
        else -> emptyList()
    }
}

// Infer from a wrapper before the unconstrained T in e.g. T | Box<T>.
// A structural lookalike cannot prove the existence of a private symbol.
internal fun TypePlan.formalFor(formal: TsType, actual: TsType, ops: TypeOperations, path: String): TsType {
    val type = head(formal)
    if (actual.kind in setOf("any","dynamic","unknown","input")) return type
    if (type.kind == "ref" && actual.application(type.text) != null) return type
    val ordinary by lazy { actual.kind != "shape" || ops.record(actual).text.isEmpty() }
    if (type.kind == "spreadTuple" && actual.isSequence && type.only.kind == "param") return type.only
    if (type.isTuple && ordinary && !actual.isSequence) invalid(path, "TS2345 Expected a tuple")
    if (type.kind == "fn" && !actual.isFunction && actual.kind !in setOf("union","nullable") && ordinary)
        invalid(path, "TS2345 Expected a function")
    // Scalars and functions have real structural properties. Only TS's
    // selected platform library knows which required keys they lack.
    if ((type.kind == "record" || type.kind=="ref") && formal.kind == "ref" && !actual.isObjectValue && actual.kind != "kotlin" &&
        declarations[formal.text]?.parts?.getOrNull(3)?.missingRequirements(actual,emptyMap()) == true) {
        val decl = declarations.getValue(formal.text)
        val label = decl.parts.getOrNull(2)?.text?.takeIf { it.isNotEmpty() } ?: type.describe()
        invalid(path, "TS2345 Expected " + label + " with " + decl[3].parts.joinToString { it.text })
    }
    if (actual.isObjectValue && (type.kind == "record" || type.kind == "ref")) {
        val record = parameterRecord(type)
        if (record != null && ordinary) {
            val keys = ops.record(actual).parts.mapTo(mutableSetOf()) { it.text }
            val relevant = record.parts.filter { !it.optional || it.text in keys }
            val missing = relevant.find { it.text !in keys && it[0].kind in setOf("ref","fn") }
            if (missing != null && head(missing[0]).kind == "fn")
                invalid(path, "TS2345 Missing required property '" + missing.text + "'")
            if (relevant.isEmpty() && keys.isNotEmpty() && record.parts.isNotEmpty())
                invalid(path, "TS2559 No properties in common with " + record.describe())
            return record.copy(parts = relevant)
        }
    }
    if (type.kind != "union") return type
    val options = mutableListOf<TsType>()
    fun collect(t: TsType, depth: Int) {
        if (depth > 12 || options.size > 128) unsupported("union inference budget")
        val entry = head(t)
        if (entry.kind == "union") entry.parts.forEach { collect(it, depth + 1) }
        else options.add(entry)
    }
    collect(type,0)
    if (actual.isPromise) {
        val choices = options.filter { it.isPromise && (actual.kind=="promise" || it.kind=="promiseLike") }
        if (choices.size==1 && options.all { it.isPromise || it.kind in setOf("param","null","undefined") })
            return choices.single()
    }
    val sequence = options.find { it.kind == "param" }
    if (actual.isSequence && sequence != null && options.all {
        it == sequence || it.kind == "spreadTuple" && it.only == sequence
    }) return sequence
    if (options.any { it.kind == "unknown" || it.kind == "any" }) return TsType("unknown")
    if (options.none { it.kind == "ref" && branded(it) || it.kind == "fn" }) return type
    if (!ordinary) unsupported("unavailable wrapper identity",path)
    if (options.any { it.kind != "param" && it.kind != "fn" && !branded(it) }) return type
    val matching = options.filter { opt -> when (opt.kind) {
        "ref" -> actual.application(opt.text) != null
        "fn" -> actual.isFunction
        else -> false
    } }
    if (matching.size == 1) return matching.single()
    if (matching.size > 1) {
        val arguments = matching.map { opt ->
            val applied = actual.application(opt.text) ?: unsupported("competing callback patterns")
            opt.parts.zip(applied.parts).filter { it.first.kind !in setOf("unknown","any") }
        }
        if (arguments.distinct().size == 1) return matching.first()
        unsupported("competing union candidates",path)
    }
    options.filter { it.kind == "param" }.singleOrNull()?.let { variable ->
        if (actual.isObjectValue) {
            val names = ops.record(actual).parts.mapTo(mutableSetOf()) { it.text }
            val slots = options.filter { it.kind == "ref" }.flatMap { readSlots(it,variable) }
                .filter { it.text in names }.distinctBy { it.text }
            if (slots.isNotEmpty()) {
                // Infer from the overlapping fields. Validate the original
                // union after substitution, including the required brand.
                return TsType("structural",parts=listOf(TsType("record",parts=slots),type))
            }
        }
        return variable
    }
    invalid(path,"TS2345 No compatible wrapper or function")
}

internal fun TsType.missingRequirements(actual: TsType, rows: Map<String, TsType>): Boolean {
    if (kind == "anyGuard") return parts.all { it.missingRequirements(actual, rows) }
    if (kind != "requires") return false
    val v = actual.surface
    if (v.kind == "null" || v.kind == "undefined") return true
    if (v.kind == "kotlin") return true
    if (v.kind == "record" || v.kind == "shape") {
        val row = if (v.kind == "shape") rows[v.text] ?: return false else v
        if (row.text.isNotEmpty()) return false
        return parts.any { key -> row.parts.none { it.text == key.text } }
    }
    val tag = when {
        v.isSequence -> "array"
        v.isFunction -> "function"
        v.kind == "int" -> "number"
        else -> v.widen().kind
    }
    return tag in text.split(',')
}
