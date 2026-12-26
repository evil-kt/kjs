package dev.kjs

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
