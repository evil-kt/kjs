package dev.evilkt.kmr.compiler

import dev.evilkt.kmr.type.*

/**
 * A declaration in a native scope. Keep the original contract for the
 * provider (e.g. overloads or a deferred read). No artificial source span.
 */
data class ProjectedMember<T : Any>(
    val name: String, val contract: T, val read: KType,
    val write: KType? = null, val discriminator: String = ""
)

/** Index the declarations of one instantiated view. A receiver identity is
 * part of linkage, even if two views expose identical contracts. */
class ProjectionScope<T : Any>(owner: LinkName, members: List<ProjectedMember<T>>) : Scope {
    val receiver = ClassType(owner.symbol())
    private val contracts = linkedMapOf<SymbolId, T>()
    private val all = members.map { member ->
        val id = owner.copy(owners = listOf(receiver.classifier.key),
            kind = "member", name = member.name, discriminator = member.discriminator).symbol()
        require(contracts.put(id, member.contract) == null) { "Conflicting member in $owner: ${member.name}" }
        Binding(PropertyDeclaration(id, member.name, member.read, member.write), dispatchReceiver = receiver)
    }
    private val index = all.groupBy { it.name }
    val names: Set<String> get() = index.keys
    override fun lookup(query: NameQuery): List<Binding> = when {
        !query.prefix -> index[query.name].orEmpty()
        query.name.isEmpty() -> all
        else -> all.filter { query.matches(it.name) }
    }

    /** A provider must disambiguate overloads. Never pick an arbitrary one. */
    fun single(name: String): T? = index[name]?.singleOrNull()?.let { contracts.getValue(it.declaration.id) }
}
