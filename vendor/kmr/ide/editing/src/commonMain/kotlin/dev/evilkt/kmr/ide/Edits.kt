package dev.evilkt.kmr.ide

import dev.evilkt.kmr.compiler.*

data class DocumentVersion(val stamp: Long, val text: String)
data class TokenEdit(val range: Span, val expected: String, val replacement: String)

/** A preview is bound to the entire read set. Reject partial edits, including changes to an untouched input. */
class EditPreview private constructor(
    val documents: Map<String, DocumentVersion>, val edits: List<TokenEdit>, val changes: Map<String, String>
) {
    fun verify(current: (String) -> DocumentVersion?) {
        check(documents.all { (path, before) -> current(path) == before }) { "Document changed. Analyze again." }
    }

    companion object {
        fun prepare(documents: Map<String, DocumentVersion>, edits: List<TokenEdit>): EditPreview {
            require(edits.isNotEmpty()) { "No references to rename" }
            val unique = edits.distinct().sortedWith(compareBy({ it.range.path }, { it.range.start }))
            val changes = unique.groupBy { it.range.path }.mapValues { (path, group) ->
                val before = requireNotNull(documents[path]) { "Missing document $path" }.text
                var cursor = 0
                buildString {
                    for ((span, old, next) in group) {
                        require(span.start >= cursor && span.end > span.start && span.end <= before.length) {
                            "Invalid or conflicting edits in $path"
                        }
                        require(before.substring(span.start, span.end) == old) { "Stale token in $path" }
                        append(before, cursor, span.start)
                        append(next)
                        cursor = span.end
                    }
                    append(before, cursor, before.length)
                }
            }
            return EditPreview(documents.toMap(), unique, changes)
        }
    }
}

enum class EditForm { DIRECT, ALIAS, DESTRUCTURE, UNSUPPORTED }
data class Usage(val id: ExternalId, val range: Span, val spelling: String, val form: EditForm = EditForm.DIRECT)

fun interface SpellingRule {
    /** Return null to keep a local alias unchanged. Reject unsupported language constructs explicitly. */
    fun replace(use: Usage, name: String): String?
}

class SourceLinks(private val uses: List<Usage>) {
    fun at(path: String, offset: Int): Usage? {
        val local = uses.filter { it.range.path == path }
        val matches = local.filter { offset in it.range.start until it.range.end }
        return matches.ifEmpty { local.filter { it.range.end == offset } }.distinct().singleOrNull()
    }

    fun preview(path: String, offset: Int, name: String, documents: Map<String, DocumentVersion>,
                rule: SpellingRule): EditPreview {
        val origin = requireNotNull(at(path, offset)) { "No unique source declaration" }
        val edits = uses.distinct().filter { it.id == origin.id }.mapNotNull { use ->
            require(use.form != EditForm.UNSUPPORTED && at(use.range.path, use.range.start) == use) {
                "Ambiguous or unsupported use in ${use.range.path}"
            }
            val replacement = rule.replace(use, name) ?: return@mapNotNull null
            TokenEdit(use.range, use.spelling, replacement)
        }
        return EditPreview.prepare(documents, edits)
    }
}
