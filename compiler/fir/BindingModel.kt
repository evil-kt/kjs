package dev.kjs.query

import java.security.MessageDigest

// The declaration and its module stay in Node. Only a portable callable
// contract travels with a view. Its implementation is resolved by the
// consuming environment, never by executing instructions from a KLIB.
internal data class JsCallbackPolicy(val type: TsType, val scope: String, val waits: Boolean?, val handlesRejection: Boolean?)

internal data class KotlinBinding(val contract: TsType, private val lowering: TsType?) {
    val target = lowering?.get(0)?.text
    val operation = contract.text
    val context = contract[0].text.takeIf { it.isNotEmpty() }
    val result = contract[1].text
    val generics = contract.parts.firstOrNull { it.kind=="generics" }?.parts.orEmpty()
    val keys = contract.parts.firstOrNull { it.kind=="keys" }?.parts.orEmpty().associate { it.text to it.only.text }
    val parameters = contract.parts.drop(2).dropWhile { it.kind=="keys" || it.kind=="generics" }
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
