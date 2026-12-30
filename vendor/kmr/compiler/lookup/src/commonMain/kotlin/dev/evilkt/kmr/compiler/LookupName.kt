package dev.evilkt.kmr.compiler

/** A searched scope includes empty candidate sets and losing overloads. */
data class LookupName(val scope: String, val name: String)
