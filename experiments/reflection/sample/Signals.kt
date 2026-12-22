@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package demo

import dev.kjs.reflection.Reflect
import dev.kjs.npm.vue.computed
import dev.kjs.npm.vue.effect
import dev.kjs.npm.vue.ref
import dev.kjs.npm.vue.stop

@Reflect
data class Reading(val title: String, var copies: Int = 1) {
    fun label(prefix: String = "Shelf"): String = "$prefix/$title/$copies"
}

@JsExport
fun observeReading(raw: dynamic): dynamic {
    val original = raw.unsafeCast<Reading>()
    val state = ref(original)
    val selected = computed { state.value.label() }
    var updates = 0
    val runner = effect {
        updates++
        selected.value
    }
    val read: () -> String = { selected.value }
    val count: () -> Int = { updates }
    val close: () -> Unit = { stop(runner) }
    val result = js("({})")
    result.proxy = state.value
    result.read = read
    result.count = count
    result.close = close
    return result
}
