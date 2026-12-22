@file:OptIn(kotlin.js.ExperimentalJsExport::class)
package types

import dev.kjs.npm.vue.computed
import dev.kjs.npm.vue.reactive as observe
import dev.kjs.npm.vue.ref
import dev.kjs.npm.vue.shallowReactive
import dev.kjs.npm.vue.watch

// One underlying ref, three access paths. Try exchanging the reads below.
@JsExport
fun observeCounts(changed: (Int, Int) -> Unit): () -> Unit {
    val count = ref(2)
    val source = record("count" to count, "items" to arrayOf(count))
    val deep = observe(source)
    val shallow = shallowReactive(source)

    val property: Int = deep.count
    val element: Int = deep.items[0].value
    val original: Int = shallow.count.value
    check(property == element && element == original)

    val doubled = computed { deep.count * 2 }
    val stop = watch(doubled) { next, previous -> changed(next, previous) }
    deep.count = 5
    check(shallow.count.value == 5 && doubled.value == 10)
    return { stop() }
}
