package dev.evilkt.kmr.compiler

/** Deterministic traversal. A missing node is a boundary supplied by the caller's platform. */
data class DependencyClosure<K>(val roots: Set<K>, val included: Set<K>, val external: Set<K>)

fun <K : Any> dependencyClosure(roots: Iterable<K>, edges: Map<K, Collection<K>>): DependencyClosure<K> {
    val seeds = roots.toCollection(linkedSetOf())
    val pending = ArrayDeque(seeds)
    val included = linkedSetOf<K>()
    val external = linkedSetOf<K>()
    while (pending.isNotEmpty()) {
        val key = pending.removeFirst()
        val children = edges[key]
        if (children == null) external.add(key)
        else if (included.add(key)) pending.addAll(children)
    }
    return DependencyClosure(seeds, included, external)
}

/** Attribute calls inside local functions and lambdas to the enclosing top-level implementation.
 * Declaration spans distinguish private helpers with identical signatures in different files.
 */
fun FrontendResult.functionDependencies(): Map<Span, Set<Span>> {
    val bodies = functions.filter { it.signature != null && it.hasBody && !it.expected }
    val owners = bodies.groupBy { it.origin.path }.mapValues { (_, group) -> group.map { it.origin }.sortedBy { it.start } }
    val result = bodies.associate { it.origin to linkedSetOf<Span>() }
    val symbols = functions.filter { it.signature != null }.mapTo(hashSetOf()) { it.origin }
    fun edge(use: Span, target: Span?) {
        if (target == null || target !in symbols) return
        val file = owners[use.path] ?: return
        val index = file.binarySearchBy(use.start) { it.start }
        val owner = file.getOrNull(if (index >= 0) index else -index - 2) ?: return
        if (use.end <= owner.end) result.getValue(owner).add(target)
    }
    for (call in calls) edge(call.use, call.target)
    for (reference in references) edge(reference.use, reference.target)
    return result
}

/** The largest dependency-closed subset of locally lowerable declarations.
 * Keep strongly connected components together, including cycles without an external caller.
 * Each excluded node records a direct blocker, so a diagnostic can trace back to the first failing operation.
 */
data class AvailableSources<K>(val closure: DependencyClosure<K>, val blockedBy: Map<K, K>)

fun <K : Any> availableSources(
    edges: Map<K, Collection<K>>, candidates: Set<K>, provided: Set<K> = emptySet()
): AvailableSources<K> {
    val users = mutableMapOf<K, MutableList<K>>()
    val viable = edges.keys.filterTo(linkedSetOf()) { it in candidates && it !in provided }
    val blocked = linkedMapOf<K, K>()
    val failures = ArrayDeque<K>()
    for (caller in viable) for (target in edges.getValue(caller)) {
        if (target in provided) continue
        users.getOrPut(target) { mutableListOf() }.add(caller)
        if (target !in viable) failures.add(target)
    }
    while (failures.isNotEmpty()) {
        val next = failures.removeFirst()
        for (caller in users.remove(next).orEmpty()) if (viable.remove(caller)) {
            blocked[caller] = next
            failures.add(caller)
        }
    }
    val roots = viable.filterTo(linkedSetOf()) { users[it].orEmpty().none(viable::contains) }
    val reached = mutableSetOf<K>()
    fun visit(root: K) {
        val pending = ArrayDeque(listOf(root))
        while (pending.isNotEmpty()) {
            val node = pending.removeFirst()
            if (node in viable && reached.add(node)) pending.addAll(edges.getValue(node))
        }
    }
    roots.forEach(::visit)
    for (key in viable) if (key !in reached) {
        roots += key
        visit(key)
    }
    val selected = dependencyClosure(roots, edges.filterKeys(viable::contains))
    check(selected.included == viable && provided.containsAll(selected.external))
    return AvailableSources(selected, blocked)
}
