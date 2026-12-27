package dev.kjs

/**
 * A single native reference, represented by the reference itself in kjs.
 * Annotate a shared abstract carrier too. Unmarked subclasses remain boxed.
 * Opt in to boxedInit only for setup that applies to the Kotlin box itself.
 */
@Target(AnnotationTarget.CLASS)
@Retention(AnnotationRetention.BINARY)
annotation class KjsInline(val boxedInit: Boolean = false)

/**
 * The named type of a reference that is already native in JS. The optional
 * value property identifies the readable payload of a single-argument type.
 * This marker never changes the runtime representation or adds a constructor.
 */
@Target(AnnotationTarget.CLASS)
@Retention(AnnotationRetention.BINARY)
annotation class JsType(val module: String, val name: String, val valueProperty: String = "")

/**
 * Inline signatures refine dynamic/jsinfer. A named typeof import contract
 * also opts in typed functions. For a dynamic result, resultType optionally
 * supplies the @JsType carrier to use when the TS declaration matches.
 * A carrier map can additionally forbid replacing its top-level keys.
 */
@Target(AnnotationTarget.FUNCTION)
@Retention(AnnotationRetention.BINARY)
annotation class JsSignature(
    val value: String,
    val resultType: kotlin.reflect.KClass<*> = Any::class,
    val readonlyKeys: Boolean = false
)

/**
 * Associate a unary projected view with its input. An inverse in the same
 * family can recover that input's type. This does not alter either JS call.
 */
@Target(AnnotationTarget.FUNCTION)
@Retention(AnnotationRetention.BINARY)
annotation class JsProjection(val family: String, val restore: Boolean = false)

/** Hide a JS API without changing Kotlin visibility. On a file, opt back
 * in to individual exports with @JsExport. */
@Target(AnnotationTarget.FILE, AnnotationTarget.CLASS, AnnotationTarget.PROPERTY,
    AnnotationTarget.FUNCTION, AnnotationTarget.CONSTRUCTOR)
@Retention(AnnotationRetention.BINARY)
annotation class JsIgnore
