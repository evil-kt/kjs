/*
 * kjs Kotlin/JS collections. Licensed under Apache 2.0 (see LICENSE).
 */
package kotlin.collections

// A result guarantee, not a new Kotlin collection interface. Only factories
// which always allocate native storage may promise it in their KLIB signature.
@Target(AnnotationTarget.TYPE)
@Retention(AnnotationRetention.BINARY)
@PublishedApi
internal annotation class JsNativeStorage

