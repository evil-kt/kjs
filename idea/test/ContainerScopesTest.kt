package dev.kjs.query

import com.intellij.openapi.application.EDT
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal suspend fun verifyContainerScopes(
    path: String, before: Map<String,String>,
    replace: suspend (String,String) -> ReferenceSnapshot, blocked: (String,String) -> Unit
) {
    val file = "Containers.kt"
    val original = before.getValue(file)
    val source = original + """
        |private fun aliases(book: Book, album: Album, flag: Boolean) {
        |    val a = fromBook(book)
        |    val b = fromAlbum(album)
        |    val branch = if (flag) listOf(a) else listOf(a,a)
        |    val good = branch.first().title
        |    val history = listOf(a, b)
        |    val mixed = history.first().title
        |    val live = box(a)
        |    val copy = live
        |    copy.value = b
        |    val later = live.value.title
        |    val records = arrayListOf(a)
        |    records.add(b)
        |    val added = records.last().title
        |    val memories = arrayOf(a)
        |    memories[0] = b
        |    val mutated = memories[0].title
        |    class Independent(val title: String)
        |    class Faux(val value: Independent)
        |    fun ref(x: Any) = Faux(Independent("title"))
        |    val shadow = ref(a).value.title
        |    val unchanged = "title"
        |}
        """.trimMargin()
    val data = replace(file,source)
    fun at(pattern: String) = source.lastIndexOf(pattern).also { check(it>=0) } + pattern.lastIndexOf("title")
    check(data.at(path,at("branch.first().title"))?.key?.owner=="Book")
    check(data.uses.none { it.file==path && it.start==at("ref(a).value.title") })
    for (pattern in listOf("history.first().title","live.value.title","memories[0].title","records.last().title")) {
        val offset = at(pattern)
        val hits = data.uses.filter { it.file==path && it.start==offset }
        check(data.at(path,offset)==null && hits.all { it.form==UsageForm.UNCERTAIN } &&
            hits.map { it.key.owner }.toSet()==setOf("Book","Album")) { "Unsafe route $pattern: $hits" }
    }
    withContext(Dispatchers.EDT) { blocked("displayName","Ambiguous") }
    check(replace(file,original).uses.none { it.form==UsageForm.UNCERTAIN })
    println("[containers] branches, mixed records, writes and a shadowed ref verified")
}
