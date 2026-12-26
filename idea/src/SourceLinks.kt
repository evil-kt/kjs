package dev.kjs.query

// Session-local values only. A declaration key is scoped to a target and
// source module. A projected type ID cannot identify a declaration.
internal data class ExportKey(val module: String, val kotlin: String?, val owner: String, val name: String, val kind: String,
                              val original: String = name)
internal enum class UsageForm { DIRECT, DESTRUCTURE, NAVIGATE, UNCERTAIN }
internal data class SourceUse(
    val key: ExportKey, val file: String, val start: Int, val end: Int, val form: UsageForm
) {
    fun replacement(name: String): String? = when (form) {
        UsageForm.DIRECT -> name
        UsageForm.DESTRUCTURE -> "$name: "+key.name
        else -> null
    }
}

internal data class SourceTarget(val file:String,val offset:Int,val identifier:String?=null,val source:SourceTarget?=null)
internal data class ReferenceSnapshot(
    val revision: Long,
    val digests: Map<String,String>,
    val uses: List<SourceUse>,
    val definitions: Map<Pair<String,String>,SourceTarget>,
    val problems: Map<String,List<String>>
) {
    val byFile = uses.groupBy { it.file }
    val byName = uses.groupBy { it.key.name }

    // A caret may sit just after the identifier. Prefer the token at the
    // caret, and never break ties between two source mappings.
    fun at(file:String, offset:Int):SourceUse? {
        val ranges = byFile[file] ?: return null
        val inside = ranges.filter { offset in it.start until it.end }
        val hit = if (inside.isEmpty()) ranges.singleOrNull { it.end == offset } else inside.singleOrNull()
        return hit?.takeUnless { it.form == UsageForm.UNCERTAIN }
    }
}
