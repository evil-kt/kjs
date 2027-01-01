package dev.kjs.query

internal fun unsupported(reason: String, path: String = "-1"): Nothing = throw NoRule(reason, path)
internal fun invalid(path: String, diagnostic: String): Nothing = throw Mismatch(path, diagnostic)

internal val TsType.isTuple get() = kind == "tuple" || kind == "readonlyTuple" || kind == "pair"
internal val TsType.isArray get() = kind == "array" || kind == "readonlyArray"
internal val TsType.fixedArray get() = kind=="readonlyArray" && text=="KotlinArray"
internal fun TsType.resizeRisk(expected: TsType): String? = if (fixedArray && expected.kind=="array")
    "Kotlin Array has fixed length, but "+expected.describe()+" permits resizing. Use a readonly TS parameter or a resizable JsArray/ArrayList."
    else null
internal val TsType.members: List<TsType> get() = when (kind) {
    "union" -> parts
    "never" -> emptyList()
    "nullable" -> buildList {
        add(only)
        if (text != "undefined") add(TsType("null"))
        if (text.isNotEmpty()) add(TsType("undefined"))
    }
    else -> listOf(this)
}
internal fun TsType.widen(): TsType = when (kind) {
    "shape" -> if (initializer != null) copy(parts=emptyList()) else this
    "text" -> TsType("string")
    "numeric" -> TsType("number")
    "bool" -> TsType("boolean")
    "int" -> TsType("int")
    else -> this
}
internal fun union(types: List<TsType>): TsType {
    val unique = types.flatMap { it.members }.distinct()
    return when {
        unique.any { it.kind == "any" } -> TsType("any")
        unique.any { it.kind == "unknown" } -> TsType("unknown")
        unique.isEmpty() -> TsType("never")
        unique.size == 1 -> unique.single()
        else -> TsType("union", parts = unique)
    }
}
internal fun TsType.describe(): String = when (kind) {
    "binary" -> text
    "asyncIterable","iterable","iterator","iterableIterator" -> kind.replaceFirstChar { it.uppercase() }+"<"+only.describe()+">"
    "promise","promiseLike" -> (if (kind=="promise") "Promise" else "PromiseLike")+"<"+only.describe()+">"
    "text" -> quote(text)
    "numeric" -> "number ($text)"
    "bool" -> "boolean ($text)"
    "int" -> "number (Kotlin Int)"
    "union" -> parts.joinToString(" | ") { it.describe() }
    "nullable" -> members.joinToString(" | ") { it.describe() }
    "array", "readonlyArray" -> (if (kind=="readonlyArray") "readonly " else "") +
        (if (this[0].kind == "union") "(" + this[0].describe() + ")" else this[0].describe()) + "[]"
    "jsMap","readonlyMap","jsSet","readonlySet" -> parts.joinToString(", ",collectionName()+"<",">") { it.describe() } +
        (if (text.isEmpty()) "" else " (Kotlin "+text.substringAfterLast('.')+")")
    "list", "pair", "tuple", "readonlyTuple" -> parts.joinToString(", ", "[", "]") { it.describe() }
    "record" -> parts.joinToString(", ", "{ ", " }", limit = 8) { it.text }
    "shape" -> evidence?.text?.takeUnless { it.isEmpty() || it.startsWith("return:") }?.substringAfterLast('.') ?: "object"
    "instance" -> this[1].text.takeUnless { it.isEmpty() || it.startsWith("return:") }?.substringAfterLast('.') ?: surface.describe()
    "kotlin" -> text
    else -> kind
}

// Each call has a private, bounded evaluator. There is deliberately no TypeScript
// parser or global symbol table here. All declaration references are pre-resolved.
internal class TypeOperations(
    private val plan: TypePlan,
    private val rows: Map<String, TsType>,
    private val partial: Boolean = false,
    private val deferNamedFields: Boolean = false,
    private val arguments: List<TsType> = emptyList()
) : TypeRules {
    private var remaining = 8192
    private var depth = 0
    private val active = mutableSetOf<TsType>()

    private fun tick() {
        if (--remaining < 0 || depth >= 64) unsupported("type evaluation budget")
    }

    override fun record(t: TsType): TsType = when (t.kind) {
        "instance" -> record(t[0])
        "shape" -> t.initializer ?: rows[t.text] ?: unsupported("unknown receiver")
        "record" -> t
        // Only a same-ClassId witness from this call can supply the fields of
        // an opaque Kotlin import. Never infer declaration identity by shape.
        "kotlin" -> t.parts.singleOrNull()?.takeIf { it.kind=="record" }
            ?: arguments.asSequence().filter { it.kind == "kotlin" && it.text == t.text }
                .mapNotNull { it.parts.singleOrNull()?.takeIf { row -> row.kind=="record" } }
                .distinct().singleOrNull() ?: unsupported("opaque Kotlin object")
        else -> unsupported("expected finite record, got " + t.kind)
    }

    // The overload and its arguments have already been checked. A type that
    // fails to expand can still have a usable generic surface. Only substitute
    // the fields we can prove and keep a witness for each unresolved sibling.
    override fun result(t: TsType, vars: Vars, target: String?): TsType {
        try {
            referenceView(t,vars)?.let { return it }
            val value = eval(t,vars)
            // A solved member can still be impossible to express in Kotlin
            // (e.g. string | number). Keep a path until projection finishes.
            if (value.kind=="record" && value.text.isEmpty() && target!=null) {
                return TsType("returnView",parts=listOf(value,returnEvidence(target,vars)))
            }
            return value
        } catch (miss: NoRule) {
            if (remaining <= 0 || miss.reason.contains("budget")) throw miss
            dictionary(t,vars,target)?.let { return it }
            val decl = if (t.kind == "ref") plan.declarations[t.text] else null
            val path = decl?.parts?.getOrNull(2)?.text.orEmpty()
            val record = if (decl != null) plan.body(t) else t
            val fields = when (record.kind) {
                "record" -> record
                "tagged" -> record[0]
                else -> throw miss
            }
            val witness = when {
                path.isNotEmpty() -> TsType("evidence",path,listOf(t.copy(parts=plan.argumentsOf(t).values.map { eval(it,vars) })))
                target != null -> returnEvidence(target,vars)
                else -> throw miss
            }
            val members = fields.parts.map { f ->
                if (f.kind == "method") return@map TsType("remoteMethod",f.text,listOf(TsType("arity","-1")))
                try { f.copy(parts = f.parts.map { eval(it,vars) }) }
                catch (e: NoRule) {
                    if (f.kind=="operator" || remaining <= 0 || e.reason.contains("budget")) throw e
                    val head = plan.head(f[0])
                    if (!f.optional && head.kind == "fn") {
                        val args = head[0].parts
                        val arity = if (args.any { it.kind!="required" }) -1 else args.size
                        return@map TsType("remoteMethod",f.text,listOf(TsType("arity",arity.toString())))
                    }
                    TsType("pending", f.text, listOf(TsType("hint","TS")))
                }
            }
            if (members.none { it.kind != "pending" }) throw miss
            val tags = if (record.kind == "tagged") record.parts.drop(1) else emptyList()
            return instance(TsType("record",parts=members),witness.text,witness.parts+tags)
        }
    }

    // A string index describes an operation, not a finite set of fields.
    // Only materialize it at the result boundary; keyof still sees an open
    // domain. Keep the element used for writes separate from checked reads.
    private fun dictionary(t: TsType, vars: Vars, target: String?): TsType? {
        var body = t
        var depth = 0
        while (body.kind == "ref" && ++depth <= 12) body = plan.body(body)
        val mutable: Boolean
        val item: TsType
        val members = mutableListOf<TsType>()
        when (body.kind) {
            "dictionary" -> {
                mutable = body.text != "readonly"
                item = eval(body[0],vars)
                members.addAll(fields(body[1],vars,false).parts)
            }
            "map" -> {
                if (body[1] != TsType.missing || body[2].parameter(body.text) || eval(body[0],vars).kind != "string") return null
                mutable = body[3].text[0] != '+'
                val raw = eval(body[2],vars)
                item = if (body[3].text[1] == '+') union(listOf(raw,TsType("undefined"))) else raw
            }
            else -> return null
        }
        val read = if (plan.uncheckedIndex) union(listOf(item,TsType("undefined"))) else item
        fun operator(name: String, vararg types: TsType) =
            TsType("operator",name,listOf(TsType("function",parts=types.toList())))
        members.add(operator("get",TsType("string"),read))
        if (mutable) members.add(operator("set",TsType("string"),item,TsType("void")))
        val row = TsType("record",parts=members)
        return if (target == null) row else TsType("returnView",parts=listOf(row,returnEvidence(target,vars)))
    }

    override fun eval(t: TsType, vars: Vars): TsType {
        tick()
        depth++
        try {
            fun term(i: Int) = eval(t[i], vars)
            return when (t.kind) {
                "unsupported" -> unsupported(t.text)
                "param" -> {
                    val value = vars[t.text] ?: unsupported("unbound type parameter " + t.text)
                    if (value.kind == "unavailableDefault") unsupported(value.text)
                    value
                }
                "ref" -> reference(t, vars)
                "promise","promiseLike","asyncIterable","iterable","iterator","iterableIterator" -> unary(t.kind,term(0))
                "awaited" -> term(0).awaited(rows)
                "keys" -> keys(term(0))
                "index" -> index(term(0), term(1))
                "map" -> mapped(t, vars)
                "array", "readonlyArray" -> t.copy(parts=listOf(term(0))+t.parts.drop(1))
                "jsMap","readonlyMap","jsSet","readonlySet" -> t.copy(parts=t.parts.map { eval(it,vars) })
                "spreadTuple" -> {
                    val seq = term(0)
                    if (!seq.isArray && !seq.isTuple) unsupported("non-array tuple spread")
                    if (t.text != "readonly") seq else seq.copy(kind=if (seq.isArray) "readonlyArray" else "readonlyTuple")
                }
                "tuple", "readonlyTuple" -> t.copy(parts = t.parts.map { eval(it, vars) })
                "union" -> if (t.parts.any { it.kind == "unknown" }) TsType("unknown") else union(t.parts.map { eval(it, vars) })
                "intersection" -> intersection(t.parts.map { eval(it, vars) })
                "tupleView" -> unsupported("tuple intersection without a public declaration")
                "dictionary" -> unsupported("open string index")
                "record" -> fields(t, vars, false)
                "tagged" -> instance(fields(t[0], vars, true), "", t.parts.drop(1))
                "extends" -> inherit(t, vars)
                "fn" -> t.copy(parts = listOf(t[0].copy(parts = t[0].parts.map { p ->
                    p.copy(parts = listOf(eval(p.only, vars)))
                }), term(1)))
                "if" -> conditional(t, vars)
                "template" -> template(t, vars)
                "intrinsic" -> intrinsic(t.text, term(0))
                "infer" -> unsupported("unbound infer")
                else -> t
            }
        } finally { depth-- }
    }

    // A public record application needs only an identity and its argument
    // list for projection. Defer expansion until a member scope is read.
    private fun referenceView(t: TsType, vars: Vars): TsType? {
        if (t.kind!="ref") return null
        val decl = plan.declarations[t.text] ?: return null
        val identity = decl.parts.getOrNull(4)?.takeIf { it.kind=="identity" } ?: return null
        if (decl[1].kind !in setOf("record","tagged","extends")) return null
        tick()
        return TsType("namedRef",identity.text,plan.argumentsOf(t).values.map { eval(it,vars) })
    }

    private fun fieldValue(t: TsType, vars: Vars): TsType {
        if (!deferNamedFields) return eval(t,vars)
        tick()
        return when (t.kind) {
            "promise","promiseLike","asyncIterable","iterable","iterator","iterableIterator","array","readonlyArray" -> t.copy(parts=listOf(fieldValue(t[0],vars)))
            "jsMap","readonlyMap","jsSet","readonlySet" -> t.copy(parts=t.parts.map { fieldValue(it,vars) })
            "union" -> union(t.parts.map { fieldValue(it,vars) })
            else -> referenceView(t,vars) ?: eval(t,vars)
        }
    }

    private fun fields(t: TsType, vars: Vars, keepOpaque: Boolean) = t.copy(parts = t.parts.map { property ->
        if (property.kind == "operation") return@map plan.substitute(property,vars)
        if (property.kind=="operator" && property.only.kind=="function")
            return@map property.copy(parts=listOf(property.only.copy(parts=property.only.parts.map { fieldValue(it,vars) })))
        if (deferNamedFields && t.parts.size > 96 && property.kind in setOf("val","var","val?","var?") &&
            property[0].parts.isNotEmpty()) {
            // Keep the substituted expression, not a pointer to the worker.
            // Completion can display the name without evaluating this item.
            return@map TsType("pending",property.text,listOf(TsType("hint","TS object"),
                unary("localField",plan.substitute(property,vars))))
        }
        if (property.kind == "method") {
            if (keepOpaque) return@map TsType("pending",property.text,listOf(TsType("hint","function")))
            unsupported("method receiver")
        }
        try {
            property.copy(parts = property.parts.map { fieldValue(it, vars) })
        } catch (e: NoRule) {
            when {
                // A nominal or inherited wrapper can retain the unresolved
                // member by name and defer it to the owning TS declaration.
                (keepOpaque || deferNamedFields) && remaining > 0 && !e.reason.contains("budget") ->
                    TsType("pending",property.text,listOf(TsType("hint","TS object")))
                partial -> property.copy(parts = listOf(TsType("dynamic")))
                else -> throw e
            }
        }
    })

    private fun inherit(t: TsType, vars: Vars): TsType {
        val bases = t.parts.dropLast(1).map { eval(it, vars) }
        val tail = t.parts.last()
        val own = if (tail.kind == "record") fields(tail,vars,true) else eval(tail, vars)
        val members = linkedMapOf<String, TsType>()
        for (base in bases) for (member in if (base.kind == "fn")
            listOf(TsType("operator","invoke",listOf(base))) else record(base).parts) {
            val old = members.put(member.text, member)
            if (old != null && old != member) unsupported("conflicting inherited member")
        }
        for (member in record(own).parts) {
            if (members[member.text]?.kind == "operator") unsupported("overlapping callable member")
            members[member.text] = member
        }
        return instance(TsType("record", parts = members.values.toList()), "",
            (bases + own).flatMap { it.evidence?.parts.orEmpty() })
    }

    private fun reference(t: TsType, vars: Vars): TsType {
        val decl = plan.declarations[t.text] ?: unsupported("unknown type reference")
        val bindings = linkedMapOf<String, TsType>()
        decl[0].parts.forEachIndexed { i, param ->
            val value = t.parts.getOrNull(i)?.let { eval(it, vars) }
                ?: param[1].takeUnless { it == TsType.missing }?.let {
                    try { eval(it, bindings) } catch (e: NoRule) {
                        // An unused arm may mention a default such as keyof
                        // an open array. Fail only on an actual read of it.
                        if (decl[1].kind!="if" || e.reason.contains("budget")) throw e
                        TsType("unavailableDefault",e.reason)
                    }
                }
                ?: unsupported("missing type argument")
            bindings[param.text] = value
        }
        val key = t.copy(parts = bindings.values.toList())
        val identity = decl.parts.getOrNull(4)?.takeIf { it.kind=="identity" }
        val named = identity?.let { TsType("namedRef",it.text,key.parts) }
        if (named != null && active.any { it.text == t.text }) return named
        if (!active.add(key)) return named ?: unsupported("recursive reference")
        return try {
            val name = decl.parts.getOrNull(2)?.text.orEmpty()
            if (name.isNotEmpty() && decl[1].kind=="tupleView") {
                val objectPart = eval(decl[1][0], bindings)
                return instance(record(objectPart),name,
                    listOf(key,TsType("partialTuple")) + objectPart.evidence?.parts.orEmpty())
            }
            val result = eval(decl[1], bindings)
            if (key.parts.any { it.kind=="unavailableDefault" }) return result
            val metadata = result.evidence
            if (named != null && result.surface.kind == "record")
                return instance(result.surface,name,listOf(named,key) + metadata?.parts.orEmpty())
            if (result.isArray && metadata != null && name.isNotEmpty()) {
                return result.copy(parts=listOf(result[0],TsType("evidence", name, listOf(key) + metadata.parts)))
            }
            if (result.kind == "record" && result.parts.any { it.kind in setOf("pending","operator") } && name.isNotEmpty()) {
                instance(result,name,listOf(key))
            } else if (result.kind != "instance" || metadata == null) result else {
                if (name.isEmpty() && metadata.text.isNotEmpty())
                    instance(result.surface, metadata.text, metadata.parts + key)
                else instance(result.surface, name, listOf(key) + metadata.parts)
            }
        } finally { active.remove(key) }
    }

    private fun keys(t: TsType): TsType {
        // Two applications of the same library container have the same
        // keys, including well-known symbols. Keep the domain opaque so
        // Exclude<keyof T, keyof Map<any, any>> can cancel without guessing
        // which prototype members exist in the project's selected ES lib.
        if (t.isHashCollection) return TsType("collectionKeys",t.kind)
        if (t.evidence?.parts?.any { it.kind=="partialTuple" } == true) unsupported("keys of tuple intersection")
        if (t.kind == "union") {
            val domains = t.parts.map { keys(it) }
            if (domains.any { it.kind=="collectionKeys" } && domains.distinct().size>1)
                unsupported("intersection of collection prototypes")
            val common = domains.map { it.members.toSet() }.reduce { a, b -> a intersect b }
            return union(common.toList())
        }
        if (t.kind == "any") return union(listOf(TsType("string"), TsType("number"), TsType("symbol")))
        if (t.kind == "unknown") return TsType("never")
        val obj = record(t)
        if (obj.text.isNotEmpty()) unsupported("opaque keys")
        if (obj.parts.any { it.kind=="operator" && it.text=="get" }) unsupported("open index keys")
        return union(obj.parts.filterNot { it.kind=="operator" }.map { TsType("text", it.text) })
    }

    private fun index(t: TsType, k: TsType): TsType {
        if (t.kind == "kotlin" && k.kind == "fieldKey" && k.text == t.text) return k.only
        if (t.kind == "union") return union(t.parts.map { index(it, k) })
        if (k.kind == "union") return union(k.parts.map { index(t, it) })
        if (k.kind == "never") return k
        if (t.isArray && k.kind in setOf("number", "int", "numeric")) return t[0]
        if (t.isTuple) {
            if (k.kind == "number" || k.kind == "int" && k.text.isEmpty()) return union(t.parts)
            val pos = k.text.toIntOrNull()
            if (pos != null) return t.parts.getOrNull(pos) ?: unsupported("tuple index")
        }
        if (k.kind != "text") unsupported("non-literal property index")
        val f = record(t).parts.find { it.text == k.text } ?: unsupported("unresolved key " + k.text)
        if (f.kind in setOf("method","remoteMethod","pending","operator")) unsupported("unresolved member type")
        return if (f.optional) union(listOf(f[0], TsType("undefined"))) else f[0]
    }

    private fun mapped(t: TsType, vars: Vars): TsType {
        // Homomorphic maps preserve primitives and map an array element
        // without enumerating Array.prototype or the infinite number key set.
        if (t[0].kind == "keys" && t[0].only.kind == "param" && t[1] == TsType.missing) {
            val target = eval(t[0].only, vars)
            if (target.kind == "kotlin") {
                if (t[3].text != "==") unsupported("Kotlin record modifiers")
                for (value in target.parts.singleOrNull()?.takeIf { it.kind=="record" }?.parts?.map { it[0] } ?: target.parts) {
                    val key = TsType("fieldKey",target.text,listOf(value))
                    val projected = eval(t[2],vars + (t.text to key))
                    if (union(projected.members.map { it.widen() }) != union(value.members))
                        unsupported("Kotlin argument needs a structural TS declaration")
                }
                return target
            }
            if (target.widen().kind in setOf("boolean", "number", "int", "string", "null", "undefined")) return target
            if (target.isArray) {
                val flags = t[3].text
                val readonly = flags[0] == '+' || flags[0] == '=' && target.kind == "readonlyArray"
                val value = eval(t[2], vars + (t.text to TsType("number")))
                val item = if (flags[1] == '+') union(listOf(value, TsType("undefined"))) else value
                // An identity map must not discard a container's origin.
                // Explicit +/-readonly and optionality still take effect.
                if (flags=="==" && item==target[0]) return target
                return unary(if (readonly) "readonlyArray" else "array", item)
            }
        }
        val domain = eval(t[0], vars)
        val entries = linkedMapOf<String, TsType>()
        val (read, optional) = t[3].text.toList()
        // Homomorphic maps inherit optionality and readonly from the source.
        val indexed = t[2].takeIf { it.kind == "index" && it[1] == TsType("param", t.text) }
        val source = (if (t[0].kind == "keys") t[0].only else indexed?.get(0))?.let { eval(it, vars) }
        val original = source?.takeIf { it.isObjectValue || it.kind == "kotlin" }
            ?.let { record(it).parts.associateBy { f -> f.text } }
        val homomorphic = t[0].kind == "keys" && indexed?.get(0) == t[0].only && t[1] == TsType.missing && optional == '='
        for (item in domain.members) {
            tick()
            val scope = vars + (t.text to item)
            val keys = if (t[1] == TsType.missing) item else eval(t[1], scope)
            for (key in keys.members) {
                if (key.kind != "text") unsupported("open or non-string key set")
                val name = key.text
                val inherited = original?.get(item.text)
                val mutable = read == '-' || (read == '=' && inherited?.writable != false)
                val opt = optional == '+' || (optional == '=' && inherited?.optional == true)
                if (inherited?.kind == "pending" && homomorphic) {
                    entries[name] = inherited
                    continue
                }
                val value = if (indexed != null && inherited != null) inherited[0] else eval(t[2], scope)
                val before = entries[name]
                entries[name] = if (before == null) field(name, value, mutable, opt)
                    else field(name, union(listOf(before[0], value)), before.writable && mutable, before.optional || opt)
                if (entries.size > 256) unsupported("mapped type budget")
            }
        }
        val result = TsType("record", parts = entries.values.toList())
        val meta = source?.evidence
        if (meta != null && homomorphic && read != '-') {
            return instance(result,meta.text,meta.parts + if (read == '+') listOf(TsType("readonlyView")) else emptyList())
        }
        return result
    }

    private fun intersection(items: List<TsType>): TsType {
        if (items.size == 2 && items[1].kind == "record" && items[1].parts.isEmpty()) {
            if (items[0].kind=="unknown") return items[1]
            return union(items[0].members.filterNot { it.kind in setOf("undefined", "null") })
        }
        val tags = items.flatMap { it.evidence?.parts.orEmpty() }
        val content = items.filterNot { it.kind == "instance" && it.surface.parts.isEmpty() }
        if (content.size == 1 && content[0].isArray && tags.all { it.kind == "ref" || it.optionalBrand() })
            return content[0].copy(parts=listOf(content[0][0],TsType("evidence", parts=tags.distinct())))
        val fields = content.flatMap { record(it).parts }.distinct().groupBy { it.text }.values.map { group ->
            if (group.size==1) return@map group.single()
            if (group.any { it.kind !in setOf("var","val") || it.parts.size!=1 })
                unsupported("overlapping intersection")
            val specific = group.map { it.only }.distinct().filterNot { it.kind=="unknown" }
            if (specific.size>1) unsupported("overlapping intersection")
            field(group.first().text,specific.firstOrNull() ?: TsType("unknown"),group.any { it.writable })
        }
        return instance(TsType("record", parts = fields), "", tags)
    }

    private fun conditional(t: TsType, vars: Vars): TsType {
        val test = eval(t[0], vars)
        val cases = if (t[0].kind == "param") test.members.flatMap {
            if (it.kind == "boolean") listOf(TsType("bool", "true"), TsType("bool", "false")) else listOf(it)
        } else listOf(test)
        return union(cases.map { actual ->
            val scope = if (t[0].kind == "param") vars + (t[0].text to actual) else vars
            if (actual.kind == "unknown") {
                val bound = eval(t[1],scope)
                if (bound.kind in setOf("unknown","any")) return@map eval(t[2],scope)
                if (bound.members.all { it.kind in setOf("string","boolean","number","bigint","symbol","callable",
                    "null","undefined","object","text","numeric","bool","fn","record") }) return@map eval(t[3],scope)
                unsupported("unresolved conditional")
            }
            if (actual.kind in setOf("any","dynamic")) unsupported("unresolved conditional")
            val captures = match(actual, t[1], scope)
            if (captures == null) eval(t[3], scope) else eval(t[2], scope + captures)
        })
    }

    // The library's Parameters/ReturnType aliases both lower to a single rest
    // parameter. Keep capture local to the true arm and to this union member.
    private fun match(actual: TsType, pattern: TsType, vars: Vars): Vars? {
        tick()
        if (pattern.kind == "infer") return mapOf(pattern.text to actual)
        if (actual.kind in setOf("dynamic","any","unknown","input")) unsupported("open conditional argument")
        if (pattern.isIteratorProtocol) return actual.iterationItem(pattern.kind)?.let { match(it,pattern.only,vars) }
        if (pattern.isPromise) {
            if (!actual.isPromise) {
                if (actual.isObjectValue && record(actual).parts.any { it.text=="then" })
                    unsupported("structural thenable")
                return null
            }
            if (pattern.kind=="promise" && actual.kind=="promiseLike") return null
            return match(actual.only,pattern.only,vars)
        }
        // Reject an impossible container before evaluating any infer slots.
        // Non-native structural lookalikes with all required names still
        // need the checker to decide their method and iterator signatures.
        if (pattern.isHashCollection) {
            if (!actual.isHashCollection) {
                if (actual.isObjectValue || actual.kind=="kotlin") {
                    val row=record(actual)
                    val required=if (pattern.kind.endsWith("Map")) "get" else "has"
                    if (row.text.isNotEmpty() || row.parts.any { it.text==required } && row.parts.any { it.text=="size" })
                        unsupported("structural collection inference")
                }
                if (actual.kind in setOf("union","nullable")) unsupported("non-distributive collection inference")
                return null
            }
            if (pattern.parts.size!=actual.parts.size || pattern.mutableHash && !actual.mutableHash) return null
            val bindings = mutableMapOf<String,TsType>()
            for ((part,value) in pattern.parts.zip(actual.parts)) {
                if (part.kind in setOf("any","unknown")) continue
                val got = match(value,part,vars) ?: return null
                if (got.any { (key,t) -> key in bindings && bindings[key]!=t }) unsupported("conflicting captures")
                bindings.putAll(got)
            }
            return bindings
        }
        if (pattern.kind == "unsupported" && pattern.parts.firstOrNull()?.missingRequirements(actual, rows) == true) return null
        if (actual.isTuple && pattern.isTuple && actual.parts.size == 1 && pattern.parts.size == 1) {
            // A one-element tuple suppresses distributivity in TS.
            return match(actual.only,pattern.only,vars)
        }
        if (pattern.kind == "ref") {
            val applied = actual.application(pattern.text)
            if (applied != null) {
                val captures = mutableMapOf<String, TsType>()
                val args = plan.argumentsOf(pattern).values
                if (args.size != applied.parts.size) unsupported("incomplete type arguments")
                for ((i, arg) in args.withIndex()) {
                    if (arg.kind in setOf("any","unknown")) continue
                    val item = applied.parts.getOrNull(i) ?: unsupported("missing declaration argument")
                    val got = match(item,arg,vars) ?: return if (assignable(actual,eval(pattern,vars))) emptyMap() else null
                    if (got.any { (k,v) -> captures[k]?.let { it != v } == true }) unsupported("conflicting captures")
                    captures.putAll(got)
                }
                return captures
            }
            if (plan.missingBrand(pattern,actual)) {
                if (actual.kind == "shape" && record(actual).text.isNotEmpty()) unsupported("unknown external brand")
                return null
            }
            val body = plan.declarations[pattern.text]?.get(1)
            if (body?.isContainer==true || body?.isHashCollection==true || body?.kind in setOf("union","intersection","tagged","param","ref","fn")) {
                if (!active.add(pattern)) unsupported("recursive conditional")
                return try { match(actual,plan.body(pattern),vars) } finally { active.remove(pattern) }
            }
        }
        if (pattern.kind == "union") {
            if (pattern.parts.any { it.kind in setOf("unknown","any") }) return emptyMap()
            if (actual.kind in setOf("union","nullable")) {
                return if (actual.members.all { match(it,pattern,vars)?.isEmpty() == true }) emptyMap()
                    else unsupported("non-distributive union constraint")
            }
            var undecided: NoRule? = null
            val matches = mutableListOf<Vars>()
            for (item in pattern.parts) {
                try {
                    val got = match(actual,item,vars) ?: continue
                    if (got.isEmpty() && matches.isEmpty()) return emptyMap()
                    matches.add(got)
                } catch (e: NoRule) { undecided = e }
            }
            if (undecided != null) throw undecided
            if (matches.distinct().size > 1) unsupported("competing captures")
            return matches.firstOrNull()
        }
        if (pattern.kind == "intersection") {
            // Disjoint literal guards short-circuit even when an unrelated
            // branch would require instantiating an opaque type. any absorbs &.
            if (pattern.parts.any { it.kind in setOf("any", "dynamic") ||
                    it.kind == "param" && vars[it.text]?.kind in setOf("any","dynamic") }) return emptyMap()
            val captures = mutableMapOf<String,TsType>()
            for (item in pattern.parts) {
                if (item.kind == "tagged" && item[0].parts.isEmpty() && item.parts.drop(1).all { it.optionalBrand() }) continue
                val got = match(actual,item,vars) ?: return null
                if (got.keys.any { it in captures }) unsupported("conflicting intersection captures")
                captures.putAll(got)
            }
            return captures
        }
        if (pattern.kind == "tagged") {
            if (actual.kind == "shape" && record(actual).text.isNotEmpty()) unsupported("unknown external brand")
            val keys = pattern.parts.drop(1)
            val known = actual.evidence?.parts.orEmpty()
            if (keys.any { it.kind == "brand" && it !in known }) return null
            if (pattern[0].parts.isEmpty()) return if (keys.any { it in known }) emptyMap() else null
        }
        if (pattern.kind == "fn" && !actual.isFunction && (actual.kind != "shape" || record(actual).text.isEmpty())) return null
        if (pattern.kind == "fn" && actual.kind == "function" && pattern[0].parts.isEmpty() && pattern[1].kind == "infer") {
            if (actual.parts.size != 1) return null
            return mapOf(pattern[1].text to actual.only)
        }
        if (pattern.isArray && pattern.only.kind == "infer") {
            val element = when {
                actual.isArray -> actual[0]
                actual.isTuple -> union(actual.parts)
                actual.kind == "shape" -> unsupported("structural array inference")
                else -> return null
            }
            if (pattern.kind == "array" && actual.kind.startsWith("readonly")) return null
            return mapOf(pattern.only.text to element)
        }
        val rest = if (pattern.kind == "fn") pattern[0].parts.singleOrNull()?.takeIf { it.kind == "rest" } else null
        if (rest != null) {
            val fn = when (actual.kind) {
                "function" -> actual.parts
                "fn" -> actual[0].parts.map {
                    if (it.kind != "required") unsupported("optional or variadic function inference")
                    it.only
                } + actual[1]
                else -> unsupported("non-callable inference")
            }
            val bindings = mutableMapOf<String, TsType>()
            if (rest.only.kind == "infer") bindings[rest.only.text] = TsType("tuple", parts = fn.dropLast(1))
            else if (rest.only.kind != "any" && rest.only != unary("array", TsType("any"))) unsupported("constrained rest inference")
            val result = match(fn.last(), pattern[1], vars) ?: return null
            if (result.keys.any { it in bindings }) unsupported("conflicting captures")
            return bindings + result
        }
        return if (assignable(actual, eval(pattern, vars))) emptyMap() else null
    }

    private fun intrinsic(op: String, value: TsType): TsType = union(value.members.map {
        // Capitalize<string> and its relatives still have a perfectly usable
        // string view. Retain the open operation until projection so it can't
        // become a fabricated finite key or resolve a conditional by accident.
        if (it.kind == "string" || it.kind == "stringPattern") return@map TsType("stringPattern", op)
        if (it.kind != "text" || it.text.any { c -> c.code > 127 }) unsupported("non-ASCII or open string operation")
        TsType("text", when (op) {
            "Uppercase" -> it.text.uppercase()
            "Lowercase" -> it.text.lowercase()
            "Capitalize" -> it.text.replaceFirstChar(Char::uppercase)
            "Uncapitalize" -> it.text.replaceFirstChar(Char::lowercase)
            else -> unsupported("string intrinsic " + op)
        })
    })

    private fun template(t: TsType, vars: Vars): TsType {
        var strings = listOf(t.text)
        for (span in t.parts) {
            val values = eval(span.only, vars).members
            if (strings.size * values.size > 128) unsupported("template product budget")
            strings = strings.flatMap { prefix -> values.map {
                if (it.kind !in setOf("text", "numeric", "bool")) unsupported("open template")
                prefix + it.text + span.text
            } }
        }
        return union(strings.map { TsType("text", it) })
    }

    override fun assignable(actual: TsType, expected: TsType): Boolean {
        tick()
        if (actual.kind == "fieldKey") return when (expected.kind) {
            "symbol","number" -> false
            "string" -> true
            else -> unsupported("Kotlin argument needs a structural TS declaration")
        }
        if (expected.kind == "stringPattern" || actual.kind == "stringPattern") unsupported("open string constraint")
        if (actual == expected || actual.kind == "never" || expected.kind == "unknown" || expected.kind == "any") return true
        if (expected.kind=="binary" && actual.kind=="binary") return false
        if (actual.kind=="collectionKeys" || expected.kind=="collectionKeys") unsupported("collection prototype keys")
        if (actual.kind == "slot" || expected.kind == "slot") unsupported("opaque declaration type argument")
        if (actual.kind=="input" && expected.isHashCollection) return false
        if (actual.kind == "input" || expected.kind == "input") unsupported("opaque Kotlin input")
        // An explicit TS 'any' in a declaration (for example the default
        // getter of a generic interface) is assignable to every type except
        // never. A naked conditional on any is still indeterminate in match.
        if (actual.kind == "any") return expected.kind != "never"
        if (actual.kind in setOf("dynamic", "unknown", "unsupported")) unsupported("uncertain assignability")
        if (actual.kind == "union" || actual.kind == "nullable") return actual.members.all { assignable(it, expected) }
        if (expected.kind == "union" || expected.kind == "nullable") {
            var uncertain: NoRule? = null
            for (option in expected.members) try {
                if (assignable(actual, option)) return true
            } catch (e: NoRule) { uncertain = e }
            if (uncertain != null) throw uncertain
            return false
        }
        if (expected.kind == "kotlin") return actual.kind == "kotlin" && actual.text == expected.text
        if (actual.widen() == expected || actual.kind == "int" && expected.kind == "number") return true
        if (actual.kind in setOf("numeric", "int") && expected.kind == "numeric") {
            return actual.text.toDoubleOrNull()?.let { it == expected.text.toDoubleOrNull() } ?: false
        }
        if (expected.isIteratorProtocol) return actual.iterationItem(expected.kind)?.let { assignable(it,expected.only) } == true
        if (expected.isPromise) {
            if (actual.isObjectValue && record(actual).parts.any { it.text=="then" })
                unsupported("structural thenable")
            return actual.isPromise && (actual.kind=="promise" || expected.kind=="promiseLike") &&
                assignable(actual.only,expected.only)
        }
        if (expected.isHashCollection) {
            if (!actual.isHashCollection || actual.parts.size!=expected.parts.size) return false
            if (!expected.acceptsCollectionOrigin(actual)) return false
            if (expected.mutableHash && !actual.mutableHash) return false
            // Both the key and the value of a JS Map can be written. In
            // particular a Kotlin Int storage location cannot accept 1.5.
            return actual.parts.zip(expected.parts).all { (a,b) ->
                assignable(a,b) && (!expected.mutableHash || assignable(b,a))
            }
        }
        if (expected.isArray) {
            if (actual.kind == "readonlyArray" && expected.kind == "array") return false
            if (actual.isArray) {
                // A JS writer can insert any value allowed by its bound.
                // An ordinary record cannot stand in for a Kotlin instance.
                if (expected.kind == "array" && (actual.text in setOf("ArrayList","JsArray") || actual[0].kind=="kotlin") &&
                    !assignable(expected[0],actual[0])) return false
                return assignable(actual[0], expected[0])
            }
            if (actual.kind == "list" || actual.isTuple) return actual.parts.all {
                assignable(it,expected[0]) && (expected.kind!="array" || it.kind!="kotlin" || assignable(expected[0],it))
            }
            return false
        }
        if (expected.isTuple) {
            if (!actual.isTuple && actual.kind != "list") return false
            return actual.parts.size == expected.parts.size && actual.parts.indices.all { assignable(actual[it], expected[it]) }
        }
        if (expected.kind in setOf("fn","function","callable") && actual.isObjectValue) {
            val method = record(actual).parts.firstOrNull { it.kind == "operator" && it.text == "invoke" }
            if (method != null) {
                if (method[0].text=="rest" || method.parts.size>1) unsupported("specialized JS callback")
                return assignable(method[0],expected)
            }
        }
        if (expected.kind == "callable") return actual.isFunction
        if (actual.kind in setOf("fn","function") && expected.kind in setOf("fn","function")) {
            fun arguments(t: TsType): List<TsType> {
                if (t.kind == "function") return t.parts.dropLast(1)
                return t[0].parts.map {
                    if (it.kind == "rest") unsupported("variadic callback")
                    if (it.kind == "optional") union(listOf(it.only,TsType("undefined"))) else it.only
                }
            }
            val rest = if (expected.kind == "fn") expected[0].parts.singleOrNull() else null
            if (rest?.kind == "rest" && expected[1].kind == "any" &&
                (rest.only.kind == "any" || rest.only == unary("array", TsType("any")))) return true
            val inputs = arguments(actual)
            val params = arguments(expected)
            val maxRequired = if (actual.kind == "fn") actual[0].parts.indexOfLast { it.kind == "required" }+1 else inputs.size
            if (maxRequired > params.size) return false
            if (!params.zip(inputs).all { (p,i) -> assignable(p,i) }) return false
            val result = expected.parts.last()
            return result.kind == "void" || assignable(actual.parts.last(),result)
        }
        if (expected.kind == "object") return actual.kind == "kotlin" || actual.isObjectValue || actual.isArray || actual.isTuple || actual.isHashCollection || actual.isContainer ||
            actual.kind in setOf("record", "shape", "list", "function", "fn")
        if (expected.isObjectValue) {
            if (expected.evidence?.parts?.any { it.kind == "brand" && it !in actual.evidence?.parts.orEmpty() } == true) {
                if (actual.kind == "shape" && record(actual).text.isNotEmpty()) unsupported("opaque object identity")
                return false
            }
            if (record(expected).parts.isEmpty()) return actual.kind !in setOf("undefined", "null")
            val source = record(actual)
            if (source.text.isNotEmpty() || record(expected).text.isNotEmpty()) unsupported("opaque object identity")
            if (weakMismatch(source, record(expected))) return false
            return record(expected).parts.all { f ->
                val found = source.parts.find { it.text == f.text }
                if (f.kind=="operation" || found?.kind=="operation")
                    return@all found?.kind=="operation" && f.kind=="operation" &&
                        f.parts.map { it.copy(text="") } == found.parts.map { it.copy(text="") }
                if ((f.kind=="operator") != (found?.kind=="operator")) return@all false
                if (f.kind == "pending" || found?.kind == "pending") unsupported("member needed for assignability")
                if (found == null) return@all f.optional
                if ((actual.kind=="kotlin" || actual.evidence?.parts?.any { it.kind=="namedRef" }==true) && f.writable &&
                    (!found.writable || !assignable(f.writeType(plan.exactOptional),found.writeType(plan.exactOptional)))) return@all false
                // A homomorphic mapped type may carry an explicit undefined
                // on an optional key. Compare the true read sets and retain
                // the stricter contract of exactOptionalPropertyTypes.
                val read = if (f.optional && !plan.exactOptional) f.readType() else f[0]
                (f.optional || !found.optional) && assignable(found[0],read)
            }
        }
        if (expected.kind == "fn") {
            if (actual.isObjectValue && record(actual).text.isEmpty()) return false
            if (actual.isSequence || actual.widen().kind in setOf("string","number","int","boolean","null","undefined","void","kotlin"))
                return false
            unsupported("function compatibility")
        }
        if (expected.kind !in setOf("text", "string", "numeric", "number", "int", "bool", "boolean", "void", "null", "undefined", "never", "symbol", "bigint")) {
            unsupported("unhandled constraint " + expected.kind)
        }
        return false
    }
}

internal fun weakMismatch(actual: TsType, expected: TsType): Boolean =
    expected.parts.isNotEmpty() && expected.parts.all { it.optional } && actual.parts.isNotEmpty() &&
        actual.parts.none { a -> expected.parts.any { e -> e.text == a.text } }
