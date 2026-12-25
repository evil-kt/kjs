package dev.kjs

/** Public declarations are exported by default. Kept for source compatibility. */
@Target(AnnotationTarget.FILE)
@Retention(AnnotationRetention.BINARY)
annotation class JsAutoExport

/** The JS linker publishes an automatic export only from its own module. */
@PublishedApi
@Target(AnnotationTarget.FUNCTION, AnnotationTarget.PROPERTY, AnnotationTarget.CLASS)
@Retention(AnnotationRetention.BINARY)
internal annotation class JsModuleExport

/** Hide a JS API without changing Kotlin visibility. On a file, opt back
 * in to individual exports with @JsExport. */
@Target(AnnotationTarget.FILE, AnnotationTarget.CLASS, AnnotationTarget.PROPERTY,
    AnnotationTarget.FUNCTION, AnnotationTarget.CONSTRUCTOR)
@Retention(AnnotationRetention.BINARY)
annotation class JsIgnore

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

/** Null-prototype data object. Only calls with proven literal keys are lowered. */
@JsSignature("<const E extends readonly (readonly [string,unknown])[]>(...entries:E): { [P in E[number] as P[0]]: P[1] }")
fun jsObject(vararg entries: Pair<String, dynamic>): jsinfer {
    val result = js("Object.create(null)")
    for ((key,value) in entries) result[key] = value
    return result
}

// The linker's JS AST hook replaces constant-key calls with a literal.
// The implementation also works for old linkers and spilled arguments.
@PublishedApi
internal fun jsObjectData(vararg items: dynamic): jsinfer {
    val result = js("Object.create(null)")
    var i=0
    while (i<items.size) {
        result[items[i]] = items[i+1]
        i += 2
    }
    return result
}

/** Called from local Kotlin constructors by the kjs IR extension. */
@Suppress("UNUSED_PARAMETER")
@PublishedApi
internal fun finishJsProperties(instance: dynamic, visible: String, readonly: String, hidden: String) {
    js("""
        if (readonly) {
            var immutable = readonly.split('|');
            for (var i = 0; i < immutable.length; i++) {
                var key = immutable[i];
                if (Object.prototype.hasOwnProperty.call(instance,key))
                    Object.defineProperty(instance,key,{ writable:false });
            }
        }
        if (hidden) {
            var publicKeys = visible.split('|'), storage = hidden.split('|');
            var names = Object.keys(instance);
            for (var j = 0; j < names.length; j++) {
                var name = names[j];
                if (publicKeys.indexOf(name) === -1 && storage.indexOf(name.replace(/_[0-9]+$/, '')) !== -1)
                    Object.defineProperty(instance,name,{ enumerable:false });
            }
        }
    """)
}

/** Keep the native constructor, new.target and argument evaluation order. */
@Suppress("UNUSED_PARAMETER")
@PublishedApi
internal fun constructJs(ctor: dynamic, values: Array<out Any?>): dynamic = js("new ctor(...values)")

@Suppress("UNUSED_PARAMETER")
@PublishedApi
internal fun isJsInstance(value: Any?, ctor: dynamic, negated: Boolean, nullable: Boolean): Boolean {
    val matched: Boolean = if (value == null) nullable else js("value instanceof ctor")
    return matched != negated
}
