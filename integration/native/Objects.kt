@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import kotlin.properties.Delegates

data class LocalBook(val id: Int, var title: String, @JsName("isbn") val code: String) {
    init { require(id > 0) }
    val display: String get() = "$title / $code"
}
class ShelfItem(var name: String) {
    private var writes = 0
    var rank = 1
        set(value) { writes++; field = value * 2 }
    var saved = "old"
        private set
    val delayed by lazy { "$name:$rank" }
    fun save() { saved = name }
    fun updates() = writes
    @JsName("formatInt") fun format(key: Int) = key.toString()
    fun format(key: String) = key
}
open class Parent(open var title: String)
class Child(override var title: String) : Parent(title)
open class AliasedParent(@JsName("visible") open var text: String)
class AliasedChild(override var text: String) : AliasedParent(text) {
    var changes = 0
        private set
    var rank: Int by Delegates.observable(0) { _, _, _ -> changes++ }
}
class Secondary {
    val id: Int
    var name: String
    @JsName("fromName") constructor(id: Int, name: String) { this.id = id; this.name = name }
    @JsName("fromId") constructor(id: Int) : this(id, "first")
}
interface WithId { val id: Int }
class Identified(override val id: Int) : WithId

@JsExport class PublicRow(@JsName("label") var name: String, val index: Int)
@JsExport fun createBook(): dynamic = LocalBook(1,"Kotlin","123")
@JsExport fun createItem(): dynamic = ShelfItem("item")
@JsExport fun createChild(): dynamic = Child("child")
@JsExport fun createAliased(): dynamic = AliasedChild("before")
@JsExport fun readAliased(value: Any) = (value as AliasedParent).text
@JsExport fun createSecondary(): dynamic = Secondary(42)
@JsExport fun createId(): dynamic = Identified(7)
@JsExport fun readChild(value: Any) = (value as Parent).title
@JsExport fun updateItem(value: Any): String {
    val item = value as ShelfItem
    item.save()
    return "${item.rank}:${item.updates()}:${item.saved}"
}
@JsExport fun verifyBook(value: Any): Boolean {
    if (value !is LocalBook) return false
    val (id, title, code) = value
    val copy = value.copy()
    check(copy !== value && copy == value && copy.hashCode() == value.hashCode())
    check(copy.copy(title = "other") != value)
    return id == 1 && title == "JS" && code == "123" && value.display == "JS / 123"
}
