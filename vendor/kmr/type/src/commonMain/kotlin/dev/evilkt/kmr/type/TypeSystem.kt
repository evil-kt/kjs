package dev.evilkt.kmr.type

/** A session over one set of declarations and external adapters. */
class TypeSystem(
    files: List<KFile> = emptyList(),
    private val scopeProviders: List<ScopeProvider> = emptyList(),
    private val nameRule: NameResolutionRule = NameResolutionRule { _, defaults -> defaults },
    internal val relations: List<TypeRelation> = emptyList(),
    internal val inferenceRules: List<InferenceRule> = emptyList()
) {
    private val classes = mutableMapOf<SymbolId, ClassDeclaration>()

    init {
        fun index(container: DeclarationContainer) {
            for (declaration in container.declarations) {
                if (declaration is ClassDeclaration) {
                    require(classes.put(declaration.id, declaration) == null) {
                        "Duplicate classifier ${declaration.id}"
                    }
                    index(declaration)
                }
            }
        }
        files.forEach(::index)
    }

    private fun external(request: ScopeRequest) = scopeProviders.flatMap { it.provide(request) }

    fun declaredScope(container: DeclarationContainer): Scope {
        val direct = Scope { query ->
            container.declarations.filter { query.matches(it.name) }.map { Binding(it) }
        }
        return Scope.combine(listOf(direct) + external(ScopeRequest.Declared(container)))
    }

    fun exportScope(file: KFile): Scope = Scope.of(file.exports)

    /** Visit each instantiated supertype once, including a shared ancestor in a diamond. */
    internal fun hierarchy(type: KType): Sequence<KType> = sequence {
        val pending = ArrayDeque<KType>()
        val seen = mutableMapOf<SymbolId, ClassType>()
        pending.add(type)
        while (pending.isNotEmpty()) {
            val current = pending.removeFirst()
            if (current is ClassType) {
                val previous = seen.put(current.classifier, current)
                require(previous == null || previous == current) {
                    "Inconsistent supertype arguments for ${current.classifier}"
                }
                if (previous != null) continue
                val declaration = classes[current.classifier]
                if (declaration != null) {
                    val substitution = declaration.substitutionFor(current)
                    declaration.supertypes.forEach { pending.add(substitution.apply(it)) }
                }
            }
            yield(current)
        }
    }

    /** Query actual nominal ancestry (with generic substitution), never a short type name. */
    fun findSupertype(
        type: KType,
        bounds: Map<TypeParameter, List<KType>> = emptyMap(),
        matches: (SymbolId) -> Boolean
    ): ClassType? {
        val seen = mutableSetOf<TypeParameter>()
        fun search(value: KType): ClassType? {
            if (value is TypeParameter && seen.add(value))
                return bounds[value].orEmpty().firstNotNullOfOrNull(::search)
            return hierarchy(value).filterIsInstance<ClassType>().firstOrNull { matches(it.classifier) }
        }
        return search(type)
    }

    private fun ClassDeclaration.substitutionFor(type: ClassType): TypeSubstitution {
        require(typeParameterCount == type.arguments.size) { "Wrong number of type arguments for $name" }
        return TypeSubstitution(type.arguments.indices.associate { TypeParameter(id, it) to type.arguments[it] })
    }

    private fun memberBindings(receiver: KType, query: NameQuery): List<Binding> {
        val candidates = mutableListOf<Binding>()
        for (type in hierarchy(receiver)) {
            val owner = (type as? ClassType)?.let { classes[it.classifier] }
            if (owner != null) {
                val substitution = owner.substitutionFor(type)
                for (binding in declaredScope(owner).lookup(query)) {
                    if (binding.declaration !is CallableDeclaration) continue
                    candidates += binding.copy(
                        dispatchReceiver = receiver,
                        substitution = binding.substitution.then(substitution)
                    )
                }
            }
            for (scope in external(ScopeRequest.Member(type))) {
                candidates += scope.lookup(query).map { it.copy(dispatchReceiver = receiver) }
            }
        }
        // Override identities come from the language adapter. A name alone never hides an overload.
        val hidden = candidates.flatMap { (it.declaration as? CallableDeclaration)?.overrides.orEmpty() }.toSet()
        return candidates.filterNot { it.declaration.id in hidden }.distinct()
    }

    /** Members of a type, independent of the imports and implicit receivers at a use site. */
    fun memberScope(type: KType): Scope = Scope { query ->
        memberBindings(type, query).filterNot { it.isExtension }
    }

    private val Binding.isExtension get() = (declaration as? CallableDeclaration)?.extensionReceiver != null

    private fun extensions(scope: Scope, receiver: KType): Scope = Scope { query ->
        scope.lookup(query).mapNotNull { binding ->
            val decl = binding.declaration as? CallableDeclaration ?: return@mapNotNull null
            val expected = decl.extensionReceiver ?: return@mapNotNull null
            val substitution = match(expected, receiver, decl, binding.substitution) ?: return@mapNotNull null
            binding.copy(extensionReceiver = receiver, substitution = substitution)
        }
    }

    private fun defaultScopes(lookup: Lookup): List<Scope> = buildList {
        val receiver = lookup.receiver
        val context = lookup.context
        fun local(scope: Scope) {
            if (receiver != null) add(extensions(scope, receiver))
            else add(Scope { query -> scope.lookup(query).filterNot { it.isExtension } })
        }

        if (receiver != null) add(memberScope(receiver))
        context.locals.forEach(::local)
        for (implicit in context.implicitReceivers) {
            local(Scope { query -> memberBindings(implicit, query) })
        }
        context.file?.let {
            local(Scope.of(it.imports))
            local(declaredScope(it))
        }
        val request = if (receiver == null) ScopeRequest.Lexical(context)
            else ScopeRequest.Extension(receiver, context)
        local(Scope { query -> external(request).flatMap { it.lookup(query) } })
    }

    /** Resolution can stop at the first applicable group. Completion can visit all groups. */
    fun candidates(lookup: Lookup): Sequence<List<Binding>> = sequence {
        for (scope in nameRule.scopes(lookup, defaultScopes(lookup))) {
            val group = scope.lookup(lookup.query).distinct()
            if (group.isNotEmpty()) yield(group)
        }
    }
}
