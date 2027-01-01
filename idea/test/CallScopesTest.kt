package dev.kjs.query

import com.intellij.openapi.application.EDT
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal suspend fun verifyCallScopes(
    path: String, before: Map<String,String>,
    replace: suspend (String,String) -> ReferenceSnapshot, blocked: (String,String) -> Unit
) {
    val base = before.getValue("Calls.kt")
    val helpers = before.getValue("CallHelpers.kt")
    val opaque = replace("CallHelpers.kt",helpers.replace("val saved =", "println(left)\n    val saved ="))
    val at = base.indexOf("custom.title")+7
    check(opaque.at(path,at)==null)
    check(replace("CallHelpers.kt",helpers).at(path,at)?.key?.owner=="Book")

    val writes = base + """
        |private fun switchViews(book: Book, album: Album) {
        |    var slot = fromAlbum(album)
        |    val before = slot.title
        |    val prior = slot.also { original ->
        |        slot = fromBook(book)
        |        val inside = slot.title
        |        val input = original.title
        |    }
        |    val old = prior.title
        |    val after = slot.title
        |    val held = slot.let { original -> slot = fromAlbum(album); original }
        |    val viaLet = slot.title
        |    val kept = held.title
        |    run { slot = fromBook(book) }
        |    val viaRun = slot.title
        |    val mutate = { slot = fromAlbum(album) }
        |    val copied = slot
        |    mutate()
        |    val invoked = slot.title
        |    val frozen = copied.title
        |}
        """.trimMargin()
    val data = replace("Calls.kt",writes)
    fun verify(owner:String, vararg expressions:String) {
        for (expression in expressions) {
            val offset = writes.lastIndexOf(expression)+expression.indexOf("title")
            val hit = data.at(path,offset)
            check(hit?.key?.owner == owner) { "Expected $owner at $expression, got $hit" }
        }
    }
    verify("Book","val inside = slot.title","val after = slot.title","held.title","val viaRun = slot.title","copied.title")
    verify("Album","val before = slot.title","original.title","prior.title","val viaLet = slot.title","val invoked = slot.title")
    withContext(Dispatchers.EDT) { blocked("displayName","Inferred type of 'slot'") }
    println("[calls] capture before, inside and after let/run/also and local invoke verified")

    val branches = base + """
        |private fun schedule(flag: Boolean, callback: () -> Unit) { if (flag) callback() }
        |private fun uncertain(book: Book, album: Album, flag: Boolean) {
        |    val a = fromBook(book)
        |    val b = fromAlbum(album)
        |    val mixed = chooseView(a,b,flag)
        |    val read = mixed.title
        |    val exits = a.let { if (flag) return@let b; it }
        |    val outcome = exits.title
        |    var captured = a
        |    val later = { captured = b }
        |    schedule(flag,later)
        |    val future = captured.title
        |}
        """.trimMargin()
    val mixed = replace("Calls.kt",branches)
    for (expr in listOf("mixed.title","exits.title","captured.title")) {
        val offset = branches.lastIndexOf(expr)+expr.indexOf("title")
        val hits = mixed.uses.filter { it.file==path && it.start==offset }
        check(mixed.at(path,offset)==null && hits.all { it.form==UsageForm.UNCERTAIN } &&
            hits.map { it.key.owner }.toSet()==setOf("Book","Album")) { "Unproven $expr: $hits" }
    }
    withContext(Dispatchers.EDT) { blocked("displayName","Ambiguous") }
    check(replace("Calls.kt",base).at(path,at)?.key?.owner=="Book")
    println("[calls] mixed arguments, early lambda return and escaped callback protected")
}
