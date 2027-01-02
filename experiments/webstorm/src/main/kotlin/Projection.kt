package dev.kjs.webstorm

// Only physical source spans are reversible. Synthetic imports, wrappers and
// duplicated model expressions must never become editor write targets.
internal data class Span(val start: Int, val end: Int)
internal data class Problem(val range: Span, val message: String)
internal data class Report(val members: Map<Int, List<String>>, val references: Map<Span, Span>, val errors: List<Problem>)
internal data class Segment(val source: Span, val projectedStart: Int)
internal data class Projection(val code: String, val segments: List<Segment>, val model: Model) {
    fun original(start: Int, end: Int): Span? {
        val segment = segments.firstOrNull {
            it.projectedStart <= start && end <= it.projectedStart + it.source.end - it.source.start
        } ?: return null
        val delta = segment.source.start - segment.projectedStart
        return Span(start + delta, end + delta)
    }
}

internal data class Region(val start: Int, val end: Int, val prefix: String?, val suffix: String?, val replaceSyntax: Boolean)
internal data class Model(
    val imports: List<String>, val regions: List<Region>, val analysisStart: Int,
    val prefix: String?, val suffix: String?, val libraries: List<String>
) {
    // Completion inserts a dummy identifier into a nonphysical copy. Keep the
    // injection for a single edit in a Kotlin region, never across a tag.
    fun forCopy(original: CharSequence, copy: CharSequence): Model? {
        if (original.contentEquals(copy)) return this
        var start = 0
        val delta = copy.length - original.length
        while (start < minOf(original.length,copy.length) && original[start] == copy[start]) start++
        var end = original.length
        while (end > start && end + delta > start && original[end-1] == copy[end+delta-1]) end--
        val index = regions.indexOfFirst { start >= it.start && end <= it.end && it.end + delta > it.start }
        if (index < 0) return null
        return copy(regions = regions.mapIndexed { i, r ->
            if (i < index) r else r.copy(start = if (i == index) r.start else r.start + delta, end = r.end + delta)
        })
    }

    fun project(text: String): Projection {
        require(analysisStart in regions.indices)
        var previous = 0
        for (region in regions) {
            require(previous <= region.start && region.start < region.end && region.end <= text.length)
            previous = region.end
        }
        val segments = mutableListOf<Segment>()
        val code = buildString {
            imports.forEach { appendLine(it) }
            append(prefix.orEmpty())
            for (part in regions.drop(analysisStart) + regions.take(analysisStart)) {
                append(part.prefix.orEmpty())
                segments += Segment(Span(part.start, part.end), length)
                append(text, part.start, part.end)
                append(part.suffix.orEmpty())
            }
            append(suffix.orEmpty())
        }
        return Projection(code, segments, this)
    }
}
