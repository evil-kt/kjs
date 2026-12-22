@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package types

import dev.kjs.npm.vue.*
import dev.kjs.tables.echo

@JsExport
fun runEffects(): String {
    val n = ref(1)
    var seen = 0
    val runner = effect { seen = n.value; n.value + 4 }
    val before: Int = runner()
    n.value = 8
    check(seen == 8)
    val copy = echo(runner)
    check(copy === runner)
    val after: Int = copy()
    stop(copy)
    n.value = 11
    check(seen == 8)
    stop(effect { n.value.toString() })

    var updates = 0
    val handle = watch(n, { next, _ -> updates = next }, record("flush" to "sync"))
    handle.pause()
    n.value = 12
    check(updates == 0)
    handle.resume()
    check(updates == 12)
    handle.stop()
    n.value = 13
    check(updates == 12)
    handle()
    return "$before/$after/$seen/$updates"
}

@JsExport
fun runModels(): String {
    val props = record("name" to "Ada", "count" to 1)
    val name = useModel(props, "name")
    val count = useModel(props, "count")
    val first: String = name.value
    name.value = first.uppercase()
    count.value += 2
    val number: Int = count.value
    return name.value + "/" + number
}

// The macro has no ordinary Vue runtime outside an SFC.
private fun macroType() {
    val result = defineModel("name")
    val x: Any? = result.value
}
