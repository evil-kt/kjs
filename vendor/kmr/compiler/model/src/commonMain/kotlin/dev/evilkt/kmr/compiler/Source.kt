package dev.evilkt.kmr.compiler

/** Paths are logical, relative to a module. Offsets are zero-based UTF-16, end exclusive. */
data class Source(val path: String, val text: String)
data class Span(val path: String, val start: Int, val end: Int)
data class Diagnostic(
    val message: String,
    val error: Boolean,
    val span: Span? = null,
    /** Stable identifier when supplied by the native compiler. */
    val code: String? = null
) {
    // Preserve the short constructors used by JVM clients without JVM annotations.
    constructor(message: String, error: Boolean) : this(message, error, null, null)
    constructor(message: String, error: Boolean, span: Span?) : this(message, error, span, null)
}
data class Reference(val use: Span, val target: Span)
