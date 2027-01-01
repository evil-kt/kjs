package dev.evilkt.kmr.compiler

/** One target and one immutable input revision per session. The host supplies
 * detached inputs, distinguishes a rule miss from an error, and performs I/O
 * outside the cache lock. Failed transport and cancellation must be retryable. */
class ProjectionSession<Q : Any, R : Any>(
    val target: String, val variant: String, private val capacity: Int = 512
) {
    private data class Key<Q>(val binding: BindingId, val input: Q)
    private val results = linkedMapOf<Key<Q>, R>()

    init {
        require(target.isNotBlank() && variant.isNotBlank() && capacity > 0)
    }

    fun resolve(
        binding: BindingId,
        input: Q,
        local: () -> R,
        fallback: (R) -> R? = { null },
        reusable: (R) -> Boolean = { true }
    ): R {
        require(binding.source.target == target && binding.source.variant == variant) { "Foreign binding $binding" }
        val key = Key(binding, input)
        // Common LinkedHashMap maintains insertion order. Refresh a hit before eviction.
        withMonitor(results) {
            results.remove(key)?.also { results[key] = it }
        }?.let { return it }
        val initial = local()
        val answer = fallback(initial) ?: initial
        if (reusable(answer)) withMonitor(results) {
            // Another lookup may have installed the same entry while we were outside the lock.
            results.remove(key)
            results[key] = answer
            if (results.size > capacity) results.remove(results.keys.first())
        }
        return answer
    }
}
