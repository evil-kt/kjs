package dev.kjs

/** Refine the result at each call using a TypeScript call signature. */
@Target(AnnotationTarget.FUNCTION)
@Retention(AnnotationRetention.BINARY)
annotation class JsSignature(val value: String)

/** Compile-time marker. No JS wrapper or runtime type check is required. */
external interface jsinfer

/** Binary link from a shared jsinfer type to its row in the KLIB index. */
@Target(AnnotationTarget.TYPE)
@Retention(AnnotationRetention.BINARY)
annotation class JsView(val value: String)
