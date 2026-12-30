package dev.evilkt.kmr.compiler

/** A detached body. Points (including the entry and exit) use body-local indices. */
class FlowBody(predecessors: List<List<Int>>, val entry: Int, val exit: Int) {
    internal val incoming = predecessors.map { it.toList() }

    init {
        require(entry in incoming.indices && exit in incoming.indices && entry != exit)
        require(incoming.all { edges -> edges.all { it in incoming.indices } })
    }
}

/**
 * Expand only calls whose execution order a host has established. A frame owns
 * its local points; a closure may still use a slot allocated by its parent.
 * No language declarations or compiler objects enter the graph.
 */
class InvocationGraph {
    inner class Frame internal constructor(val body: FlowBody, private val base: Int) {
        private val continuations = mutableMapOf<Int, Pair<Int, Int>>()

        fun point(local: Int): Int {
            require(local in body.incoming.indices)
            return base + local
        }

        /** Append an invocation before this call's continuation. Invocations
         * at the same call site are sequenced in the order supplied. */
        fun invoke(before: Int, after: Int, callee: FlowBody): Frame {
            val start = point(before)
            val end = point(after)
            require(before != after && before in body.incoming[after])
            val prior = continuations[after]
            require(prior == null || prior.first == start) { "Inconsistent call boundary" }
            val child = allocate(callee)
            edges[child.point(callee.entry)] = listOf(prior?.second ?: start)
            val last = child.point(callee.exit)
            // Only splice the selected edge. Other branches may reach the
            // continuation without executing this call.
            val replace = prior?.second ?: start
            edges[end] = edges[end].map { if (it == replace) last else it }
            continuations[after] = start to last
            return child
        }
    }

    private val edges = mutableListOf<List<Int>>()
    val size: Int get() = edges.size

    private fun allocate(body: FlowBody): Frame {
        val frame = Frame(body, edges.size)
        for (incoming in body.incoming) edges.add(incoming.map(frame::point))
        return frame
    }

    fun root(body: FlowBody): Frame {
        check(edges.isEmpty()) { "A graph has one root" }
        return allocate(body)
    }

    fun <T : Any> points(stores: Map<Int, FlowStore<T>>): List<FlowPoint<T>> {
        require(stores.keys.all { it in edges.indices })
        return edges.mapIndexed { index, incoming -> FlowPoint(incoming, stores[index]) }
    }
}
