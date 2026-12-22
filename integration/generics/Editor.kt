package types

import dev.kjs.npm.vue.computed
import dev.kjs.npm.vue.ref
import dev.kjs.npm.vue.reactive as observe
import dev.kjs.npm.vue.shallowReactive
import dev.kjs.npm.vue.watch
import dev.kjs.npm.vue.effect
import dev.kjs.npm.vue.stop
import dev.kjs.npm.vue.useModel
import dev.kjs.npm.vue.defineEmits
import dev.kjs.tables.labels

fun editViews() {
    val count = ref(2)
    val raw = record("count" to count, "user" to record("name" to "Ada"))
    val state = observe(raw)
    val kept = shallowReactive(raw)
    val summary = computed { state.user }
    val bag = record("summary" to summary)
    val user: String = summary.value.name
    val deep: Int = state.count
    val shallow: Int = kept.count.value
    watch(summary) { next, previous ->
        val name: String = next.name
        val before: String = previous.name
    }
    watch({ state.user }) { current, old ->
        val change: String = old.name + current.name
    }
    val runner = effect { count.value + 2 }
    val initial: Int = runner()
    val words = labels()
    val message: String = words["title"]
    val model = useModel(record("name" to "Ada"), "name")
    val modelName: String = model.value
    val send = defineEmits(arrayOf("save","paste"))
    send("save", message)
    stop(runner)
    count.value = shallow + deep
}
