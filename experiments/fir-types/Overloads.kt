package sample
import dev.kjs.jsinfer
import dev.kjs.JsView

@JsName("nameOnly")
fun select(value: @JsView("{ name: string }") jsinfer): String = value.name

@JsName("idOnly")
fun select(value: @JsView("{ id: number }") jsinfer): Double = value.id

fun calls(): String {
    val name: String = select(user())
    val num: Double = select(record("id" to 2.0))
    return name + num
}
