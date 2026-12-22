@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package types

import dev.kjs.npm.vue.effect
import dev.kjs.npm.vue.ref
import dev.kjs.npm.vue.stop
import dev.kjs.tables.labels

@JsExport
fun signals(): String {
    val messages = labels()
    val prefix: String = messages["title"]
    messages["status"] = "ready"

    val count = ref(1)
    var last = 0
    val runner = effect {
        last = count.value
        count.value * 2
    }
    val first: Int = runner()
    count.value = 3
    val next: Int = runner()
    stop(runner)
    count.value = 7
    check(last == 3)
    return "$prefix/$first/$next/" + messages["status"]
}
