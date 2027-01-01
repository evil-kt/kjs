package dev.kjs.query

// The local TS plan is the immutable import baseline. During an unsaved
// refactoring, reinterpret only literal property keys linked to a specific
// Kotlin classifier. Never rewrite ordinary strings or mutate the cached plan.
internal fun TypePlan.withRenamedKeys(binding: String, names: Map<String,String>): TypePlan {
    if (names.isEmpty()) return this
    val signature = bindings[binding] ?: return this
    val changed = mutableMapOf<String,TsType>()
    val seen = mutableSetOf<String>()

    fun key(t: TsType, owner: TsType?): TsType {
        if (owner?.kind != "kotlin") return t
        if (t.kind == "union") return t.copy(parts=t.parts.map { key(it,owner) })
        if (t.kind != "text") return t
        val renamed = names[owner.text+"."+t.text] ?: return t
        return t.copy(text=renamed)
    }

    fun rewrite(type: TsType): TsType {
        val definition = if (type.kind=="ref") declarations[type.text] else null
        if (definition != null && seen.add(type.text)) {
            val updated = rewrite(definition)
            if (updated != definition) changed[type.text] = updated
        }
        if (type.parts.isEmpty()) return type
        val parameters = definition?.get(0)?.parts.orEmpty()
        val parts = type.parts.mapIndexed { i, item ->
            val nested = rewrite(item)
            if (type.kind=="index" && i==1) return@mapIndexed key(nested,type[0])
            // For F<T, K extends keyof T> our evidence is the resolved
            // constraint and concrete T, independent of F's exported name.
            val bound = parameters.getOrNull(i)?.parts?.firstOrNull()
            if (bound?.kind != "keys") return@mapIndexed nested
            val target = bound.only
            val owner = if (target.kind=="param") {
                type.parts.getOrNull(parameters.indexOfFirst { it.text==target.text })
            } else target
            key(nested,owner)
        }
        return if (parts == type.parts) type else type.copy(parts=parts)
    }
    val updated = rewrite(signature)
    if (updated == signature && changed.isEmpty()) return this
    return copy(declarations=declarations+changed,bindings=bindings+(binding to updated))
}
