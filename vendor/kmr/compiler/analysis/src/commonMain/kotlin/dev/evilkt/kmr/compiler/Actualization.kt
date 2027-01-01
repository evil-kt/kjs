package dev.evilkt.kmr.compiler

/** A checked language-level pairing. K2 must validate the complete source fragments before binding. */
data class ActualBinding(val signature: String, val expectation: Span, val implementation: Span)

fun FrontendResult.actualBindings(): List<ActualBinding> {
    require(successful) { "Cannot bind platform declarations after frontend errors" }
    val expected = functions.filter { it.expected && it.signature != null }.groupBy { it.signature }
    val actual = functions.filter { it.actual && it.signature != null }.groupBy { it.signature }
    require(expected.keys == actual.keys) {
        "Unmatched expectations: ${expected.keys - actual.keys}, unmatched implementations: ${actual.keys - expected.keys}"
    }
    return expected.map { (signature, candidates) ->
        val declaration = candidates.single()
        val implementation = actual.getValue(signature).single()
        require(implementation.hasBody) { "Missing actual body for $signature" }
        ActualBinding(requireNotNull(signature), declaration.origin, implementation.origin)
    }.sortedBy { it.signature }
}

/** Project complete expect declarations from a checked module. Mask other text rather than
 * moving offsets. A fragment retains the original package and imports and maps back to the original spans. */
fun ModuleAnalysis.expectSources(declarations: Collection<FunctionShape>, preambleEnds: Map<String, Int>): List<Source> {
    require(result.successful)
    val originals = input.sources.associateBy { it.path }
    return declarations.groupBy { it.origin.path }.map { (path, group) ->
        val original = originals.getValue(path).text
        val masked = original.toCharArray()
        for (index in preambleEnds.getValue(path) until original.length)
            if (masked[index] != '\n' && masked[index] != '\r') masked[index] = ' '
        for (fn in group) {
            require(fn.expected && !fn.hasBody)
            original.toCharArray(masked, fn.origin.start, fn.origin.start, fn.origin.end)
        }
        Source(path, masked.concatToString())
    }
}
