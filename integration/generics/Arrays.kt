@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package types

import dev.kjs.npm.vue.reactive as observe
import dev.kjs.npm.vue.ref
import dev.kjs.npm.vue.watch
import dev.kjs.npm.vue.watchEffect

@JsExport
fun inlineGetter(): String {
    val count = ref(10)
    var message = ""
    val stop = watch({ count.value }, { next, old ->
        val x: Int = next
        val y: Int = old
        message += "$x/$y"
    }, record("flush" to "sync"))
    count.value = 20
    stop()
    val stop2 = watch({ count.value.toString() }) { current, prev ->
        val now: String = current
        val before: String = prev
        message += now + before
    }
    stop2()
    val stop3 = watch({ count.value }, { current, prev ->
        val now: Int = current
        val before: Int? = prev
        message += "/$now/$before"
    }, record("immediate" to true))
    stop3()
    val model = record("count" to count.value)
    val read = watch({ model }) { current, previous ->
        val delta: Int = current.count - previous.count
        check(delta == 0)
    }
    read()
    return message
}

@JsExport
fun syncOptions(): String {
    val source = ref(3)
    var total = 0
    val sync = watchEffect({ total = source.value }, record("flush" to "sync"))
    source.value = 7
    check(total == 7)
    sync()
    var last: Int = -1
    val stop = watch(source, { _, old ->
        val x: Int = old
        last = x
    }, record("flush" to "sync", "immediate" to false))
    source.value = 8
    stop()
    return "$total/$last"
}

@JsExport
fun watchArrays(): dynamic {
    val first = ref(1)
    val second = ref(2)
    val log = arrayOf<String>()
    val sources = arrayOf(first, second)
    val options = record("immediate" to true)
    val stopList = watch(sources, { values, old ->
        val sum: Int = values[0] + values[1]
        log.asDynamic().push("list/" + sum + "/" + old.size)
    }, options)
    val array = observe(sources)
    val stopProxy = watch(array, { values, old ->
        val sum: Int = values[0].value + values[1].value
        log.asDynamic().push("proxy/" + sum + "/" + (old?.size ?: -1))
    }, options)
    val stopInline = watch(arrayOf(first, second)) { current, previous ->
        val diff: Int = current[0] - previous[0]
        log.asDynamic().push("inline/" + diff)
    }
    val close: () -> Unit = { stopList(); stopProxy(); stopInline() }
    return record("first" to first,"log" to log,"close" to close)
}
