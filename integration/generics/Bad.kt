package types

import dev.kjs.npm.vue.*
import dev.kjs.npm.vue.reactive as observe

fun invalidViews() {
    val count = ref(1)
    count.value = "bad"
    val acceptsBoth = ref(record("n" to count))
    acceptsBoth.value = record("n" to "wrong")
    val obj = observe(record("count" to count))
    obj.count.value
    val plain = unref(record("value" to 3))
    val c = computed { count.value + 1 }
    c.value = 2
    val raw = shallowReactive(record("n" to count))
    val n: Int = raw.n
    readonly(obj).count = 8
    watch(c) { _, previous -> val x: String = previous }
    watch({ count.value }) { next, _ -> val wrong: Boolean = next }
    watch({ count.value }, { _, previous -> val x: Int = previous }, record("immediate" to true))
    watch(c, { _, previous -> val x: Int = previous }, record("immediate" to true))
    val saved = record("immediate" to false)
    saved.immediate = true
    watch(c, { _, previous -> val x: Int = previous }, saved)
    watchEffect({ count.value }, record("flush" to "syncc"))
    val options = record("flush" to "sync")
    options.flush = "slow"
    watchEffect({ count.value }, options)
    computed(123)
    computed(record("other" to false))
    observe(3)
    watch("s", { _: String, _: String -> })
    val write: (Int) -> Unit = { count.value = it }
    val read: () -> String = { count.value.toString() }
    val edit = computed(record("get" to read, "set" to write))
    edit.value = "bad"
    val getter = toRef { count.value.toString() }
    val ok: String = unref(getter)
    getter.value = "new"
    val reader = ref(Reader("Ada", 1, true, null))
    reader.value = "wrong"
    reader.value.missing
}
