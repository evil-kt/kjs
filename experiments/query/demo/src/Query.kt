@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package demo

import dev.kjs.tables.query
import dev.kjs.tables.named
import dev.kjs.tables.inspect
import dev.kjs.tables.pick
import dev.kjs.tables.convert
import dev.kjs.tables.signals
import dev.kjs.tables.formatter
import dev.kjs.tables.select
import dev.kjs.tables.transform
import dev.kjs.npm.vue.camelize
import dev.kjs.npm.vue.capitalize
import dev.kjs.npm.vue.isRef
import dev.kjs.npm.vue.ref
import dev.kjs.npm.vue.unref

@JsExport
fun selectedUser(): String {
    val users = query("users", arrayOf("id", "name"))
    val user = users[0]
    // Try completion after user. Add "email" to arrayOf to make user.email valid.
    val name: String = user.name
    val id: Double = user.id
    return "$name #${id.toInt()}"
}

@JsExport
fun contact(): String {
    val user = query("users", arrayOf("email"))[0]
    return user.email.uppercase()
}

@JsExport
fun orderLabel(): String {
    val order = query("orders", arrayOf("id", "total_cents"))[0]
    val code: String = order.id
    return "$code: ${order.total_cents.toInt()}"
}

@JsExport
fun genericCalls(input: String): String {
    val size: Double = convert(input)
    val text: String = convert(size)
    val item = named("fromKotlin", size)
    val count: Double = pick(item, "fromKotlin")
    val info = inspect(input)
    val amount: Double = inspect(count).amount
    return "${info.text.uppercase()} $text ${item.fromKotlin} $amount"
}

@JsExport
fun signalEnabled(): Boolean {
    val events = signals("save")
    return events.onSave && !events.offSave
}

@JsExport
fun callbackLabels(): String {
    val labels = select("users", arrayOf("name", "id")) { user ->
        user.name.uppercase() + " #" + user.id.toInt()
    }
    val emails = query("users", arrayOf("email"))
    val contacts = transform(emails) { it.email.lowercase() }
    return labels[0].lowercase() + " " + contacts[0]
}

@JsExport
fun memberAndNpm(): String {
    val formatter = formatter("KVUE: ")
    val tag = formatter.wrap("title", "sample")
    val result = formatter.label(capitalize(camelize("user-profile")))
    val state = ref(result)
    check(isRef(state))
    val text: String = unref(state)
    return text + " / " + tag.title
}
