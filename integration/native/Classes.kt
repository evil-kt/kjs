@file:OptIn(kotlin.js.ExperimentalJsExport::class, kotlin.js.ExperimentalJsCollectionsApi::class)
package fixtures

import local.classes.Merged
import local.classes.Labels
import local.classes.Access
import local.classes.Nullable
import local.classes.Tags
import local.classes.Task
import local.classes.processTags
import local.classes.BookBox
import local.classes.saved
import local.classes.stores
import local.classes.maybe
import local.classes.labels
import local.classes.accessor
import local.classes.Service
import local.classes.Mapper
import local.classes.make
import local.classes.pages
import local.classes.WithInvoke
import local.classes.Names
import local.classes.Catalog
import local.classes.Parent
import local.classes.Child
import local.classes.Other
import local.classes.hybrid
import local.classes.Box
import local.classes.Default
import local.classes.Deep
import local.classes.default as format
import local.classes.`object` as settings
import local.store.Book
import local.store.Page
import local.store.Store
import local.store.default as BookStore
import kotlin.js.collections.JsArray
import kotlin.js.collections.JsReadonlyArray
import local.reexport.Source
import local.reexport.Identifier
import local.reexport.Namespace
import local.only.Label
import local.jsstore.default as JSStore
import npm.vue.Ref
import npm.vue.ref

private fun <T> identity(value: T) = value
fun recursive(x: Deep<Book>): String = x.next.next.value[0][0].title
fun defaults(first: Box<Book>, second: Box<Book,String>, fallback: Default, cell: Ref<Book>, b: Book): String {
    first.value=b
    second.value="hello"
    cell.value=b
    return first.value.title + second.value.title + fallback.item + cell.value.title
}
private fun localRef(book: shelf.Book): Ref<shelf.Book> = ref(book)
@JsExport fun cells(): String {
    val exported: Ref<Book> = ref(pages().current)
    exported.value.title = "typed"
    val local = localRef(shelf.Book(7, "local"))
    local.value.title = "native"
    return exported.value.title + "/" + local.value.title
}
fun readonlyPage(page: Page<Book>): String? = page.next?.items?.get(0)?.title
fun accepted(a: JsArray<Book>, b: JsReadonlyArray<Book>, c: Array<out Book>) =
    BookStore(a).find(1.0).title + BookStore(b).find(1.0).title + BookStore(c).find(1.0).title
data class Aliased(val id: Int, @JsName("title") var caption: String)
private fun aliases(): String {
    val book = Aliased(1,"original")
    val exported: Book = book
    exported.title = "renamed"
    return book.caption
}
fun onlyType(label: Label): String = label.content
fun reexport(value: Identifier): Double = value.id
fun inherited(obj: Any): Boolean = obj is Parent
fun reexported(obj: Any): Boolean = obj is Source
fun isChild(obj: Any) = obj is Child
fun notParent(obj: Any) = obj !is Parent
fun nullable(obj: Any?) = obj is Parent?

private var order = ""
private fun ctor() = Parent.also { order += "R" }
private fun id(): Double { order += "I"; return 1.0 }
private fun name(): String { order += "N"; return "name" }

@JsExport fun cases(): String {
    val merged: Merged = Catalog.load()
    val label: String = Catalog.prefix + merged.name
    val v = Child(1.0,"child")
    val p: Parent = v
    check(inherited(p) && reexported(p) && isChild(p) && nullable(null) && notParent(Other(3.0,"ref")))
    val x: String = p.label("hello")
    val y: Double = p.label(2.0)
    val alias = identity(Parent)
    val created = arrayOf(alias)[0](5.0,"new")
    val tag: String = alias.origin()
    val mode = identity(hybrid)
    val called: String = mode("plain")
    val item: Parent = mode.newInstance(6.0)
    check(Source === Parent && Namespace.status.short == "ok")
    val again = ctor()(id(),name())
    check(order == "RIN" && again.title=="name")
    val fn: String = format(y)
    val store = JSStore("JavaScript")
    check(store.get() == "JavaScript")
    check(settings.title == "item")
    val rank: Double = settings.meta.rank
    check(rank==2.0)
    check(aliases()=="renamed")
    return label+x+fn+v.extra+v.id+p.title+created.title+tag+called+item.title+mode.tag
}

@JsExport fun crossModule(): String {
    val returned: Store<Book> = make()
    val page: Page<Book> = pages()
    val mapped = Mapper(page.current)
    val title: String = mapped.map { it.title }
    val id: Double = mapped.map { it.id }
    val built = Mapper.build { page.current }
    val alias = WithInvoke("Hi ")
    return returned.get("title") + title + id + built.value.title +
        alias.invoke("Ada") + Names("Kotlin").append(" J","S")
}

private fun aliases(items: Labels<Book>, read: Access<Book>, next: Nullable<Book>, tags: Tags): String =
    read(items[0]) + next?.title + tags[0]
fun task(value: Task): String = value.format(value.id)

@JsExport fun kinds(): String {
    val books = pages().items
    val tags: Tags = processTags()
    val format: Access<Book> = { it.title }
    val names = Names("x")
    return aliases(books,format,null,tags) + names.append(*arrayOf("a","b")) + names.append(*tags)
}

@JsExport fun receivers(): String {
    val title: String = saved.get("title")
    val nullable: String? = maybe?.get("title")
    check(stores[0].get("title") == title && nullable == "ok" && labels[0] == "tags")
    val value: Store<Book> = saved
    val inherited = BookBox(pages().current)
    accessor.current = 4.0
    Service.title = 1.0
    return inherited.value.title + title + value.get("title") + accessor.current + Service.title
}
