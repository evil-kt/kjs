package dev.kjs.query

import dev.evilkt.kmr.compiler.UsageRole

// Session-local values only. A declaration key is scoped to a target and
// source module. A projected type ID cannot identify a declaration.
internal data class ExportKey(val module: String, val kotlin: String?, val owner: String, val name: String, val kind: String,
                              val original: String = name, val firKey: String? = null, val declared: String = original)
internal enum class UsageForm { DIRECT, DESTRUCTURE, NAVIGATE, UNCERTAIN }
internal data class SourceUse(
    val key: ExportKey, val file: String, val start: Int, val end: Int, val form: UsageForm,
    val projection: String? = null, val role: UsageRole = UsageRole.REFERENCE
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
    val problems: Map<String,List<String>>,
    val parts: List<ExportPart> = emptyList(),
    val conflicts: Map<dev.evilkt.kmr.type.SymbolId,String> = emptyMap(),
    val navigation: Map<dev.evilkt.kmr.compiler.Span,List<SourceTarget>> = emptyMap()
) {
    val byFile = uses.groupBy { it.file }
    val kmr = KmrReferences(revision, parts, uses, problems)
    fun at(file:String, offset:Int) = kmr.at(file,offset)
}
