package dev.kjs.query

// Plain values survive a read action. Never hold a FIR session, PSI element
// or a TS Program in an export snapshot.
internal data class LiveKey(val kind: String, val name: String)
internal data class LiveRange(val key: LiveKey, val start: Int, val end: Int, val plugin:String? = null)
internal data class LiveValue(val source:String,val name:String,val declaration:String)
internal typealias LiveValues = Map<String,List<LiveValue>>
internal data class LiveUnit(
    val path: String, val kotlin: String?, val original: String, val ranges: List<LiveRange>
) {
    init {
        var before = 0
        for (r in ranges) {
            require(r.start >= before && r.end in (r.start + 1)..original.length)
            before = r.end
        }
    }

    // Patches are keyed by the external name, never the Kotlin spelling
    // or a textual match in an unrelated class. Preserve the real linker
    // output for all unchanged declarations, including jsinfer signatures.
    fun render(changes: Map<LiveKey,String?>): String {
        if (changes.isEmpty()) return original
        val pending = changes.toMutableMap()
        return buildString {
            var cursor = 0
            for ((key,start,end) in ranges) {
                val owner = LiveKey("class",key.name)
                val dropNamespace = key.kind=="namespace" && owner in changes && changes[owner]==null
                if (!dropNamespace && key !in changes) continue
                append(original,cursor,start)
                pending.remove(key)?.let(::append)
                cursor = end
            }
            append(original,cursor,original.length)
            for (signature in pending.values) if (signature!=null) append('\n').append(signature)
        }
    }
}

internal data class LiveSymbol(
    val name: String, val key: LiveKey?, val source: String, val lookup: Set<String>, val defines: Set<String>
)
internal data class LiveSource(val header: String, val symbols: List<LiveSymbol>)

// Keep the reverse lookup table across edits. A read action can be
// cancelled, so only the commit step mutates the table.
internal class LiveLookups(sources:Map<String,LiveSource>) {
    private val index = mutableMapOf<String,MutableMap<String,MutableList<LiveSymbol>>>()

    init { for ((file,source) in sources) register(file,source) }

    private fun register(file:String, source:LiveSource) {
        for (symbol in source.symbols) for (name in symbol.lookup)
            index.getOrPut(name) { mutableMapOf() }.getOrPut(file) { mutableListOf() }.add(symbol)
    }

    fun replace(file:String, old:LiveSource, next:LiveSource) {
        if (old==next) return
        for (name in old.symbols.flatMapTo(mutableSetOf()) { it.lookup }) {
            val readers = index[name] ?: continue
            readers.remove(file)
            if (readers.isEmpty()) index.remove(name)
        }
        register(file,next)
    }

    fun readers(name:String, dirty:Set<String>, after:Map<String,LiveSource>, visit:(String,LiveSymbol)->Unit) {
        for ((file,symbols) in index[name].orEmpty()) if (file !in dirty)
            for (symbol in symbols) visit(file,symbol)
        for (file in dirty) for (symbol in after.getValue(file).symbols)
            if (name in symbol.lookup) visit(file,symbol)
    }
}

// A conservative name edge is enough to request a new analysis. Only FIR
// determines the resulting types. Include private helpers and inferred
// return types, e.g. fun title() = current().caption in a different file.
internal fun LiveLookups.affectedExports(
    before: Map<String,LiveSource>, after: Map<String,LiveSource>, dirty: Set<String>
): Map<String,Set<LiveKey>> {
    val names = linkedSetOf<String>()
    val result = linkedMapOf<String,MutableSet<LiveKey>>()
    fun mark(path:String, symbol:LiveSymbol) {
        names.addAll(symbol.defines)
        symbol.key?.let { result.getOrPut(path) { linkedSetOf() }.add(it) }
    }
    for (path in dirty) {
        val old = before[path]
        val current = after[path]
        val sameHeader = old?.header == current?.header
        val previous = old?.symbols.orEmpty().toSet()
        val next = current?.symbols.orEmpty().toSet()
        for (symbol in previous) if (!sameHeader || symbol !in next) mark(path,symbol)
        for (symbol in next) if (!sameHeader || symbol !in previous) mark(path,symbol)
    }
    if (names.isEmpty()) return result
    val queue = ArrayDeque(names)
    while (queue.isNotEmpty()) {
        readers(queue.removeFirst(),dirty,after) { path,symbol ->
            symbol.defines.filterNotTo(queue) { it in names }
            mark(path,symbol)
        }
    }
    return result
}
