@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package dev.kjs.reflection

import kotlin.reflect.KClass

// Filled by IR generation in this same frontend, before the JS linker.
private fun generatedDocument(): String = error("Missing reflection metadata plugin")
private fun generatedDispatch(slot: Int, target: Any?, args: Array<out Any?>): Any? =
    error("Missing reflection metadata plugin")

private fun argumentAt(args: Array<out Any?>, index: Int): Any? = args[index]
private fun items(value: dynamic): Array<dynamic> = value.unsafeCast<Array<dynamic>>()
private fun keys(value: dynamic): Array<String> = js("Object.keys(value)")
private fun integer(value: Any?): Boolean = js("Number.isInteger(value)")
private val empty = emptyArray<Any?>()

private fun validate(value: Any?, type: dynamic, name: String) {
    require(jsTypeOf(value) != "undefined") { "Omit $name instead of passing undefined" }
    if (value == null) {
        require(type.nullable == true || type.kind == "parameter" && type.definitelyNotNull != true || type.kind == "dynamic") {
            "Null is not allowed for $name"
        }
        return
    }
    // A Kotlin/JS cast to Int verifies typeof === 'number' only.
    val valid = when (type.name) {
        "kotlin.Byte" -> integer(value) && value.unsafeCast<Double>() in -128.0..127.0
        "kotlin.Short" -> integer(value) && value.unsafeCast<Double>() in -32768.0..32767.0
        "kotlin.Int" -> integer(value) && value.unsafeCast<Double>() in -2147483648.0..2147483647.0
        "kotlin.String" -> value is String
        "kotlin.Boolean" -> value is Boolean
        "kotlin.Double", "kotlin.Float" -> jsTypeOf(value) == "number"
        else -> true // the final Kotlin cast is generated from the IR parameter type
    }
    require(valid) { "Invalid $name, expected " + type.name }
}

@JsExport
class ModuleMetadata internal constructor(val schema: String) {
    private val classes = items(JSON.parse<dynamic>(schema).classes)

    // Never give JS a mutable reference to the live dispatch table.
    fun describe(name: String): dynamic = JSON.parse<dynamic>(JSON.stringify(row(name)))

    private fun row(name: String): dynamic =
        classes.firstOrNull { it.name == name } ?: error("No registered class $name")

    private fun run(slot: dynamic, receiver: Any?, args: Array<out Any?> = empty): Any? {
        check(slot != null) { "No live access for this declaration" }
        return generatedDispatch(slot.unsafeCast<Int>(),receiver,args)
    }

    internal fun registeredName(type: KClass<*>): String? =
        classes.firstOrNull { it.classRef != null && run(it.classRef,null) == type }?.name

    fun nameOf(value: Any): String? = registeredName(value::class)

    private fun owner(value: Any): dynamic =
        row(nameOf(value) ?: error("Unregistered receiver"))

    fun isInstance(name: String, value: Any?): Boolean = run(row(name).check,value) as Boolean

    fun singleton(name: String): Any = run(row(name).singleton,null) ?: error("No object $name")

    private fun member(owner: dynamic, group: String, name: String): dynamic {
        val matches = items(owner[group]).filter { it.key == name || it.name == name }
        if (matches.size > 1) error("Ambiguous $name, pass the exact descriptor key")
        if (matches.size == 1) return matches[0]
        val parents = items(owner.superTypes).mapNotNull { parent ->
            classes.firstOrNull { it.name == parent.name }
        }
        for (parent in parents) {
            val inherited = member(parent,group,name)
            if (inherited != null && inherited.visibility == "public") return inherited
        }
        return null
    }

    fun get(receiver: Any, property: String): Any? {
        val p = member(owner(receiver),"properties",property) ?: error("No property $property")
        check(p.read != null) { "Unreadable property $property" }
        return run(p.read,receiver)
    }

    fun set(receiver: Any, property: String, value: Any?) {
        val p = member(owner(receiver),"properties",property) ?: error("No property $property")
        check(p.write != null) { "Unwritable property $property" }
        validate(value,p.type,property)
        run(p.write,receiver,arrayOf(value))
    }

    private fun execute(receiver: Any?, fn: dynamic, args: Array<out Any?>?, named: dynamic): Any? {
        check(fn.slots != null) { "Unavailable " + fn.key + " (" + fn.disabled + ")" }
        val params = items(fn.parameters)
        val values = arrayOfNulls<Any?>(params.size)
        val names = if (args == null) keys(named) else emptyArray<String>()
        if (args != null) require(args.size <= params.size) { "Too many arguments for " + fn.key }
        for (key in names) require(params.any { it.name == key }) { "Unknown argument $key" }
        var mask = ""
        for (i in params.indices) {
            val p = params[i]
            val name = p.name.unsafeCast<String>()
            if (if (args != null) i < args.size else name in names) {
                val value: Any? = if (args != null) args[i] else named[name]
                validate(value,p.type,name)
                values[i] = value
                mask += "x"
            } else {
                require(p.optional == true) { "Missing argument $name" }
                mask += "_"
            }
        }
        val slot = fn.slots[mask]
        check(slot != null) { "Unsupported default argument combination for " + fn.key }
        return run(slot,receiver,values)
    }

    private fun constructor(name: String, key: String): dynamic =
        items(row(name).constructors).firstOrNull { if (key.isEmpty()) it.primary == true else it.key == key }
            ?: error("No constructor for $name")

    fun construct(name: String, args: Array<out Any?>, key: String = ""): Any =
        execute(null,constructor(name,key),args,null) ?: error("Cannot construct $name")

    fun constructBy(name: String, args: dynamic, key: String = ""): Any =
        execute(null,constructor(name,key),null,args) ?: error("Cannot construct $name")

    private fun method(receiver: Any, key: String): dynamic =
        member(owner(receiver),"functions",key) ?: error("No function $key")

    fun call(receiver: Any, key: String, args: Array<out Any?>): Any? =
        execute(receiver,method(receiver,key),args,null)

    fun callBy(receiver: Any, key: String, args: dynamic): Any? =
        execute(receiver,method(receiver,key),null,args)
}

// JS: import { kModuleMetadata } from "./module.mjs"; kModuleMetadata.get()
// Kotlin: kModuleMetadata.describe("demo.Book") or Book::class.reflected()
@JsExport
val kModuleMetadata: ModuleMetadata = ModuleMetadata(generatedDocument())

class ClassView<T: Any> internal constructor(val qualifiedName: String) {
    val descriptor: dynamic get() = kModuleMetadata.describe(qualifiedName)
    val isData: Boolean get() = descriptor.data
    val declaredProperties: List<String> get() = items(descriptor.properties).map { it.name as String }
    val declaredFunctions: List<String> get() = items(descriptor.functions).map { it.key as String }

    fun newInstance(vararg args: Any?): T = kModuleMetadata.construct(qualifiedName,args).unsafeCast<T>()
    fun get(instance: T, name: String) = kModuleMetadata.get(instance,name)
    fun set(instance: T, name: String, value: Any?) = kModuleMetadata.set(instance,name,value)
    fun call(instance: T, name: String, vararg args: Any?) = kModuleMetadata.call(instance,name,args)
}

fun <T: Any> KClass<T>.reflected(): ClassView<T>? =
    kModuleMetadata.registeredName(this)?.let { ClassView(it) }
