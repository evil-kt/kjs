package dev.kjs.query

import dev.evilkt.kmr.compiler.BindingId
import dev.evilkt.kmr.compiler.ExternalId
import dev.evilkt.kmr.compiler.LinkName
import dev.evilkt.kmr.compiler.ProjectedMember
import dev.evilkt.kmr.compiler.ProjectionScope
import java.util.concurrent.ConcurrentHashMap

/**
 * Shared by the CLI, the resident compiler and the IDE. Only detached TsType
 * values cross this boundary. The selected project language still interprets
 * TypeScript, including pending fields, overload selection and KLIB evidence.
 */
internal class KmrProjection(
    input: LanguageInput, private val engine: TypeProjection
) : TypeProjection by engine {
    private val module = input.module.ifBlank { "<source>" }
    internal val engineLoader get() = engine.javaClass.classLoader
    private val scopes = ConcurrentHashMap<String,ProjectionScope<TsType>>()
    private val bindings = ConcurrentHashMap<Binding,BindingId>()

    fun binding(call: Binding, environment: String): BindingId = bindings.computeIfAbsent(call) {
        val declaration = LinkName(module, "typescript", emptyList(), "call", it.declaration,
            it.signature.orEmpty())
        BindingId(ExternalId("kjs", environment, declaration), it.name)
    }

    // A scope belongs to a view in this environment. The contract itself
    // can be shared by two rows, but their declarations must remain distinct.
    fun scope(id: String): ProjectionScope<TsType> {
        scopes[id]?.let { return it }
        val record = bindingRecords.byId[id]?.record ?: row(id)
        val fields = record.parts.associateBy { it.text }.values.map { field ->
            val property = field.kind in setOf("val","var","val?","var?")
            ProjectedMember(field.text, field, if (property) field.readType() else field,
                if (property && field.writable) field.writeType(plan.exactOptional) else null)
        }
        val fresh = ProjectionScope(LinkName(module,"typescript",emptyList(),"view",id), fields)
        return scopes.putIfAbsent(id,fresh) ?: fresh
    }

    override fun member(id: String, name: String): TsType? {
        val field = scope(id).single(name) ?: return null
        return if (field.kind == "pending") engine.member(id,name) else field
    }
}
