package dev.kjs.query

import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

// Only immutable declarations and TsType arguments live here. The class
// scope and the CLI/IDE symbol objects never cross a session boundary.
internal class NamedTypes(private val plan: TypePlan, private val registry: TypeProjection) {
    private val applications = ConcurrentHashMap<String, TsType>()
    private val definitions = plan.declarations.values.mapNotNull { d ->
        d.parts.getOrNull(4)?.takeIf { it.kind == "identity" }?.let { it.text to d }
    }.toMap()
    private val active = mutableSetOf<String>()
    private val publicNames = ConcurrentHashMap<String,TsType>()
    // Re-export names can differ. Only the declaration origin ties a type
    // to its JS value. Keep this lookup linear in the size of the plan.
    private val values by lazy {
        plan.named.entries.filter { it.value[0].kind=="value" }.associate { it.value[0][1] to it.key }
    }
    fun valueFor(id:String):String? {
        val meta=plan.named[id]?.get(0) ?: return null
        return if (meta.kind=="type") values[meta[1]] else null
    }
    // Only complete, non-generic records are eligible for implicit
    // structural conversion. Computing this never asks the TS worker.
    val structural by lazy {
        registry.editorNames.keys.filterTo(linkedSetOf()) { id->
            plan.named[id]?.get(0)?.kind=="type" && !generic(id) && valueFor(id)==null &&
                registry.row(id).parts.let { fields->fields.isNotEmpty() && fields.all { it.kind in dataFields } }
        }
    }
    private val dataFields=setOf("val","var","val?","var?")

    fun restore(id: String, app: TsType) {
        applications[id] = TsType("namedRef",app.text,app[1].parts)
        publicNames[id] = app[0]
    }

    fun describe(id: String, evidence: TsType?): TsType? {
        val key = applications[id] ?: TsType("namedRef",id)
        val info = plan.named[key.text]?.get(0) ?: publicNames[id] ?: return null
        val args = key.parts.map { arg ->
            try { registry.project(arg) } catch (_: NoRule) { TsType("unknown") }
        }
        // A downstream module can invoke a constructor value it receives.
        // It cannot initiate a runtime import by supplying a name in metadata.
        val safe = info.copy(parts=info.parts.filter { it.kind in setOf("module","origin","containers") })
        return TsType("application",key.text,listOf(safe,TsType("args",parts=args)) +
            evidence?.parts.orEmpty().filter { it.kind in setOf("brand","privateBrand","optionalBrand") })
    }

    // Retain only definitions reachable through exported types and symbolic
    // method signatures. Ordinary records have no extra declaration table.
    fun catalog(rows: Collection<TsType>): TsType? {
        val retained = linkedMapOf<String,TsType>()
        fun visit(t: TsType) {
            val declaration = when (t.kind) {
                "ref" -> plan.declarations[t.text]
                "application","namedRef" -> plan.named[t.text] ?: definitions[t.text]
                "identity" -> plan.named[t.text]
                else -> null
            }
            if (declaration != null && retained.putIfAbsent(declaration.text,declaration)==null)
                declaration.parts.forEach(::visit)
            t.parts.forEach(::visit)
        }
        rows.forEach(::visit)
        if (retained.isEmpty()) return null
        return TsType("catalog",parts=retained.values.toList())
    }

    fun arguments(id: String, supplied: List<TsType>): List<TsType>? {
        val params = plan.named[id]?.get(1)?.parts ?: return null
        if (supplied.size >= params.size || params.drop(supplied.size).any { it[1] == TsType.missing }) return null
        val ops = TypeOperations(plan,registry.rows)
        val vars = linkedMapOf<String,TsType>()
        for ((i,p) in params.withIndex()) {
            val arg = supplied.getOrNull(i) ?: registry.project(ops.eval(p[1],vars))
            vars[p.text] = arg
        }
        return vars.values.drop(supplied.size)
    }

    fun violation(id: String, arguments: List<TsType?>): String? {
        val declaration = plan.named[id] ?: return null
        val params = declaration[1].parts
        val ops = TypeOperations(plan,registry.rows)
        val vars = linkedMapOf<String,TsType>()
        for ((i,p) in params.withIndex()) {
            val value = arguments.getOrNull(i) ?: continue
            vars[p.text] = value
            if (p[0] == TsType.missing) continue
            val bound = ops.eval(p[0],vars)
            if (!ops.assignable(value,bound)) return "TS2344 Type ${value.describe()} does not satisfy " +
                "${declaration[0].text}.${p.text} constraint ${bound.describe()}"
        }
        return null
    }

    fun paired(type: String, value: String): Boolean {
        val t = plan.named[type]?.get(0) ?: return false
        val v = plan.named[value]?.get(0) ?: return false
        return t.kind == "type" && v.kind == "value" && t[1] == v[1]
    }

    fun constructor(id: String, alias: String?): String? {
        val meta = plan.named[base(id)]?.get(0) ?: return null
        return meta.parts.firstOrNull { it.kind == "constructor" && (alias==null || it.text==alias) }?.text
    }

    // Array, function and nullable aliases have a native Kotlin surface.
    // The record registry is only needed for object-shaped results.
    fun nativeAlias(key: String, args: List<TsType>): TsType? {
        val valueTerm = plan.named[key]?.takeIf { it[0].kind=="value" }?.get(2)
        if (valueTerm?.isHashCollection == true || valueTerm?.isContainer == true) {
            return registry.project(TypeOperations(plan,registry.rows).eval(valueTerm))
        }
        val declaration = definitions[key] ?: return null
        if (!declaration[1].isContainer && !declaration[1].isHashCollection && declaration[1].kind !in setOf("array","readonlyArray","union","fn","param","tuple","readonlyTuple","awaited")) return null
        val value = TypeOperations(plan,registry.rows).eval(TsType("ref",declaration.text,args))
        return registry.project(value).takeIf { it.kind!="shape" }
    }

    fun field(term: TsType): TsType {
        val single = TsType("record",parts=listOf(term))
        return TypeOperations(plan,registry.rows,deferNamedFields=true).eval(single).only
    }

    fun checkerTarget(id: String): TsType? {
        val key = applications[id] ?: TsType("namedRef",id)
        val meta = plan.named[key.text]?.get(0) ?: return null
        val path = meta.parts.find { it.kind=="path" }?.text?.takeIf { it.isNotEmpty() } ?: return null
        return if (meta.kind=="value") TsType("exportValue",path,meta.parts.filter { it.kind=="containers" })
            else TsType("application",path,key.parts)
    }

    fun knows(id: String) = id in plan.named || id in definitions || applications.containsKey(id)
    fun generic(id: String) = plan.named[id]?.get(1)?.parts?.isNotEmpty() == true
    fun base(id: String) = applications[id]?.text ?: id
    fun applied(id:String):List<TsType> = applications[id]?.parts.orEmpty()
    fun label(id: String): String? {
        val key = applications[id]
        val name = (plan.named[key?.text ?: id]?.get(0) ?: publicNames[id])?.text ?: return null
        val args = key?.parts.orEmpty()
        return name + if (args.isEmpty()) "" else args.joinToString(", ", "<", ">") {
            if (it.kind == "shape") plan.named[it.text]?.get(0)?.text ?: it.describe() else it.describe()
        }
    }

    fun application(raw: TsType): String {
        // A nested explicit declaration may arrive as a structural instance
        // or as a previously interned shape. Use the same argument identity.
        val key = raw.copy(parts=raw.parts.map { t ->
            when {
                t.kind=="instance" && t.evidence?.parts?.firstOrNull()?.kind=="namedRef" -> registry.project(t)
                t.kind=="namedRef" -> registry.project(t)
                else -> t
            }
        })
        // A checker witness is derivable from a row ID. Explicit and inferred
        // applications must have the same key even when only one carried it.
        fun identity(type: TsType): TsType = when (type.kind) {
            "shape","kotlin" -> TsType(type.kind,type.text)
            else -> if (type.parts.isEmpty()) type else type.copy(parts=type.parts.map(::identity))
        }
        val id = if (key.parts.isEmpty()) key.text else {
            val bytes = MessageDigest.getInstance("SHA-256").digest(buildString { identity(key).encode(this) }.toByteArray())
            "row_" + java.util.HexFormat.of().formatHex(bytes,0,12)
        }
        applications.putIfAbsent(id,key)
        return id
    }

    fun specialize(key: String, args: List<TsType>): String =
        application(TsType("namedRef",key,args))

    // A reference back to an active declaration is kept as a row ID. Reading
    // a child later may specialize it, without walking an infinite object.
    fun materialize(id: String) {
        if (!active.add(id)) return
        try {
            val key = applications[id] ?: TsType("namedRef",id)
            val name = plan.named[key.text]
            val decl = definitions[key.text]
            val result = when {
                name?.get(0)?.kind == "value" -> name[2]
                decl != null -> TsType("ref",decl.text,key.parts)
                else -> unsupported("unknown named declaration")
            }
            val ops = TypeOperations(plan,registry.rows,deferNamedFields=true)
            if (name?.get(0)?.kind == "value" && result.kind == "ref") {
                val target = registry.project(ops.result(result,emptyMap(),null))
                if (target.kind == "shape" && target.text != id) {
                    registry.registerNamed(id,registry.row(target.text),registry.argumentType(target).evidence)
                    return
                }
            }
            val evaluated = ops.eval(result)
            val fields = evaluated.surface
            if (fields.kind != "record") unsupported("expected a record for " + (label(id) ?: id))
            registry.registerNamed(id,fields,evaluated.evidence)
        } finally { active.remove(id) }
    }
}
