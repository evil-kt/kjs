@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package demo

import dev.kjs.reflection.Reflect
import kotlin.reflect.KClass

@Target(AnnotationTarget.CLASS, AnnotationTarget.PROPERTY, AnnotationTarget.VALUE_PARAMETER,
    AnnotationTarget.FUNCTION, AnnotationTarget.FIELD, AnnotationTarget.PROPERTY_GETTER)
@Retention(AnnotationRetention.BINARY)
annotation class Label(val text: String, val rank: Int = 1)

annotation class Info(val flags: Array<String>, val model: KClass<*>, val tone: Tone)
enum class Tone { WARM, COLD }

@Reflect
interface Named {
    val title: String
    fun decorated(): String = "<$title>"
}

@Reflect
@Label("图书\n\"Book\"📚", 3)
@Info(["print","digital"], String::class, Tone.WARM)
data class Book(
    @property:Label("display") override val title: String,
    @param:Label("stock") var copies: Int = 2,
    val note: String? = null
): Named {
    @get:Label("derived")
    val total: Int get() = copies * 2

    @field:Label("storage") var status = "new"
        private set

    var discount: Int = 0
        set(value) { field = value.coerceIn(0, 100) }
    private var secret = "private"

    constructor(id: Int): this("volume-$id", 1)

    @JsName("describeForJs")
    @Label("presentation")
    fun label(prefix: String = "book", suffix: String = "!"): String =
        "$prefix:$title:$copies$suffix"

    fun format(x: Int): String = "int:$x"
    fun format(x: String): String = "str:$x"
    fun update() { status = "updated" }
    fun typed(nested: Map<String,MutableList<out Number?>?>?): List<*>? = nested?.values?.firstOrNull()
    fun caption(prefix: String = title, page: Int) = "$prefix/$page"
    fun <R> wrap(value: R): List<R> = listOf(value)
    fun join(vararg names: String): String = names.joinToString()
    suspend fun deferred(): String = "Later"
    internal fun internalMethod() = "NotCallableInternal"
    private fun hidden() = "DoNotKeepSecretBody"

    @Reflect
    class Nested(val value: String)
}

@Reflect
class Box<T>(var item: T, val next: T? = null) {
    fun take(): T = item
}

@Reflect
class Shelf<out T: CharSequence>(val value: T)

@Reflect
object Catalog {
    fun version() = "1.0"
}

@Reflect
class SealedDoor private constructor(val code: String)

@Reflect
class Counter(var n: Int) {
    fun increment(amount: Int = 1): Int { n += amount; return n }
}

@Reflect
class Options(val a: Int = 1, val b: Int = 2, val c: Int = 3, val d: Int = 4, val e: Int = 5)

class Unused {
    fun sentinel() = "DoNotKeepThisMethodBody"
}

private class PrivateClass {
    fun hidden() = "DoNotKeepPrivateClass"
}

@JsExport fun version(): String = "reflection-test"
