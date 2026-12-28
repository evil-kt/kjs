package dev.kjs.query

import java.security.MessageDigest

// The wider Kotlin parameter is confined to these synthetic invocations.
// Keep the original TS literal domain for the check after K2 inference.
internal class ScalarInput(val type: TsType, val values: List<TsType>, val numeric: Boolean,
                           val domain: TsType? = null)

internal fun TsType.scalarInput(): ScalarInput? {
    val members = if (kind=="union") parts else if (kind=="nullable") listOf(only) else listOf(this)
    val present = members.filterNot { it.kind=="null" || it.kind=="undefined" }
    if (present.isEmpty()) return null
    val numeric = present.all { it.kind=="number" || it.kind=="numeric" }
    val target = when {
        numeric -> TsType("kotlin","kotlin.Number")
        present.all { it.kind=="text" } -> TsType("string")
        present.all { it.kind=="bool" } -> TsType("boolean")
        kind=="union" && present.size>1 && present.all {
            it.kind in setOf("text","string","bool","boolean","number","numeric")
        } -> return ScalarInput(TsType("unknown"),emptyList(),false,this)
        else -> return null
    }
    val parameter = when {
        kind=="nullable" -> copy(parts=listOf(target))
        present.size!=members.size -> TsType("union", parts=listOf(target)+members.filterNot { it in present })
        else -> target
    }
    return ScalarInput(parameter,present.takeUnless { it.any { v -> v.kind=="number" } }.orEmpty(),numeric)
}

// The declaration and its module stay in Node. Only a portable callable
// contract travels with a view. Its implementation is resolved by the
// consuming environment, never by executing instructions from a KLIB.
internal data class JsCallbackPolicy(val type: TsType, val scope: String, val waits: Boolean?, val handlesRejection: Boolean?)

internal data class KotlinBinding(val contract: TsType, private val lowering: TsType?) {
    val target = lowering?.get(0)?.text
    // Local adapter ABI. Never restore executable adapter choices from a KLIB.
    val writes = lowering?.get(0)?.parts.orEmpty().filter { it.kind=="write" }.associateBy { it.text }
    val inputBox = lowering?.get(0)?.parts?.firstOrNull { it.kind=="box" }
    val operation = contract.text
    val context = contract[0].text.takeIf { it.isNotEmpty() }
    val result = contract[1].text
    val resultVariables = lowering?.get(0)?.parts?.singleOrNull { it.kind=="scope" && it.text==result }
        ?.get(1)?.parts.orEmpty().map { it.text }
    val generics = contract.parts.firstOrNull { it.kind=="generics" }?.parts.orEmpty()
    val keys = contract.parts.firstOrNull { it.kind=="keys" }?.parts.orEmpty().associate { it.text to it.only.text }
    val parameters = contract.parts.drop(2).dropWhile { it.kind=="keys" || it.kind=="generics" }
    val alternatives = writes.values.groupBy({ it[0].text }, { it.text })
    fun conversion(rule: TsType, target: String?) =
        rule.parts.getOrNull(2)?.takeIf { it.kind=="coerce" && it.text==target }?.only?.text
    val content = lowering?.get(0)?.parts?.singleOrNull { it.kind=="content" }
    val contentInputs = content?.parts.orEmpty().mapNotNullTo(mutableSetOf()) { it.text.takeIf(String::isNotEmpty) }
    fun hasDefault(p: TsType) = p.kind=="optional" || p.text in alternatives || p.text in contentInputs
    fun excludes(name: String, supplied: Collection<String>): Boolean {
        val pair = writes[name]
        if (pair!=null) return pair.parts.any { it.text in supplied } ||
            alternatives.getValue(pair[0].text).any { it in supplied }
        return supplied.any { writes[it]?.parts?.take(2)?.any { field -> field.text==name } == true }
    }
    val scalars by lazy { parameters.mapNotNull { p -> p.only.scalarInput()?.let { p.text to it } }.toMap() }
    val boxed by lazy {
        if (inputBox==null) emptySet() else parameters.filter {
            it.kind=="optional" && it.text !in writes && it.only.kind=="union" && it.text in scalars
        }.map { it.text }.toSet()
    }
    val callbacks: Map<String,JsCallbackPolicy>
    val scoped = lowering?.parts?.drop(1)?.any { it[0].text=="context" }==true

    init {
        require(contract.kind == "invoke" && contract[0].kind == "context" && contract[1].kind == "result")
        require(parameters.all { it.kind in setOf("required","optional") && it.parts.size == 1 })
        require(parameters.distinctBy { it.text }.size == parameters.size)
        val policies = lowering?.parts?.drop(1).orEmpty().associateBy { it.text }
        callbacks = parameters.mapNotNull { p ->
            val policy = policies[p.text] ?: policies["*"] ?: return@mapNotNull null
            val type = p.only
            if (type.kind!="function" || type.parts.lastOrNull()?.kind!="void") return@mapNotNull null
            require(policy.kind=="callback" && policy.parts.map { it.kind }==listOf("scope","waits","handlesRejection"))
            require(policy[0].text!="context" || context!=null)
            p.text to JsCallbackPolicy(type,policy[0].text,policy[1].text.toBooleanStrictOrNull(),
                policy[2].text.toBooleanStrictOrNull())
        }.toMap()
    }
}

// Keep free variables in structural callback arguments until K2 has inferred
// the call. A template carries no PSI or concrete call-site types. Imported
// KLIBs rebuild the same templates from their portable invoke contracts.
internal class BindingRecord(val record: TsType, val variables: List<String>) {
    val id: String = run {
        val bytes = MessageDigest.getInstance("SHA-256").digest(
            buildString { append("binding:"); record.encode(this) }.toByteArray())
        "row_" + java.util.HexFormat.of().formatHex(bytes,0,12)
    }
}

internal class BindingRecords(bindings: List<KotlinBinding>) {
    val byType = buildMap<TsType, BindingRecord> {
        fun collect(t: TsType): Set<String> {
            if (t.kind=="param") return setOf(t.text)
            if (t.parts.isEmpty()) return emptySet()
            val names = t.parts.flatMapTo(linkedSetOf(), ::collect)
            if (t.kind=="record" && names.isNotEmpty() && t !in this) put(t,BindingRecord(t,names.toList()))
            return names
        }
        for (b in bindings) if (b.generics.isNotEmpty()) b.parameters.forEach { collect(it.only) }
    }
    val byId = byType.values.associateBy { it.id }
}
