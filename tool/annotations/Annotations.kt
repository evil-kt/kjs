package dev.kjs

/**
 * A single native reference, represented by the reference itself in kjs.
 * Annotate a shared abstract carrier too. Unmarked subclasses remain boxed.
 * Opt in to boxedInit only for setup that applies to the Kotlin box itself.
 */
@Target(AnnotationTarget.CLASS)
@Retention(AnnotationRetention.BINARY)
annotation class KjsInline(val boxedInit: Boolean = false)

/** kjs refines dynamic or jsinfer results at the call site using this TypeScript signature. */
@Target(AnnotationTarget.FUNCTION)
@Retention(AnnotationRetention.BINARY)
annotation class JsSignature(val value: String)

/** Hide a JS API without changing Kotlin visibility. On a file, opt back
 * in to individual exports with @JsExport. */
@Target(AnnotationTarget.FILE, AnnotationTarget.CLASS, AnnotationTarget.PROPERTY,
    AnnotationTarget.FUNCTION, AnnotationTarget.CONSTRUCTOR)
@Retention(AnnotationRetention.BINARY)
annotation class JsIgnore
