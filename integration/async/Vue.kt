@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import npm.vue.nextTick
import npm.vue.ref
import npm.vue.watch
import npm.vue.onMounted
import kotlin.js.Promise

@JsExport suspend fun testTick(): String {
    nextTick().await()
    val x = ref("Kotlin")
    var title = ""
    val stop = watch(x) { v, _, _ ->
        nextTick().await()
        title = v.uppercase()
    }
    x.value = "Vue"
    nextTick().await()
    nextTick().await()
    stop()
    return title
}

private suspend fun saved() {
    nextTick().await()
    js("globalThis.steps.push('saved')")
}

@JsExport fun attach() {
    onMounted(::saved)
    onMounted {
        nextTick().await()
        js("globalThis.steps.push('mounted')")
    }
    onMounted {
        nextTick().await()
        error("Vue handled")
    }
}

@JsExport suspend fun next(): String {
    val message: Promise<String> = nextTick { "Hello" }
    val upper: Promise<String> = nextTick { testTick() }
    return message.await() + upper.await()
}
