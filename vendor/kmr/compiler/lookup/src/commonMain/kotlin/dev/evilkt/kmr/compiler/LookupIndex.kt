package dev.evilkt.kmr.compiler

/** Reverse index for resolved and attempted names, including absent members
 * and losing overloads. Replace a unit only after its analysis was accepted.
 * Owned by the host's serialized incremental workspace. */
class LookupIndex<U : Any> {
    private val byUnit = mutableMapOf<U, Set<LookupName>>()
    private val byName = mutableMapOf<LookupName, MutableSet<U>>()

    fun remove(unit: U) {
        for (name in byUnit.remove(unit).orEmpty()) {
            val units = byName.getValue(name)
            units.remove(unit)
            if (units.isEmpty()) byName.remove(name)
        }
    }

    fun replace(unit: U, names: Collection<LookupName>) {
        val replacement = names.toSet()
        if (byUnit[unit] == replacement) return
        remove(unit)
        byUnit[unit] = replacement
        for (name in replacement) byName.getOrPut(name) { linkedSetOf() }.add(unit)
    }

    fun users(changed: Iterable<LookupName>): Set<U> = buildSet {
        for (name in changed) addAll(byName[name].orEmpty())
    }
}
