package dev.kjs.query

import com.intellij.openapi.application.EDT
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal suspend fun verifyHigherScopes(
    path: String, before: Map<String,String>,
    replace: suspend (String,String) -> ReferenceSnapshot, blocked: (String,String) -> Unit
) {
    val file = "Higher.kt"
    val base = before.getValue(file)
    val helpers = before.getValue("HigherHelpers.kt")
    val passed = base.indexOf("invokeNow(read).title")+"invokeNow(read).".length
    val opaque = replace("HigherHelpers.kt",helpers.replace("= task()", "= error(\"no result\")"))
    check(opaque.at(path,passed)==null) { "The invocation proof survived replacement of the helper" }
    check(replace("HigherHelpers.kt",helpers).at(path,passed)?.key?.owner=="Book")

    // The same lambda is used at several sites. Distinguish captured values,
    // live cells, call-local copies and evaluation before a subsequent write.
    val switches = base + """
        |private fun changing(book: Book, album: Album) {
        |    var slot = fromBook(book)
        |    val current = { val local = slot; local }
        |    val forwarded = postpone(current)
        |    val atUse = wrap(current)
        |    val atCreation = remember(slot)
        |    val choose = { _: Any -> slot }
        |    val earlyLet = Unit.let(choose).title
        |    val earlyRun = run(current).title
        |    val early = current().title
        |    val viaCall = invokeNow(current).title
        |    slot = fromAlbum(album)
        |    val late = current().title
        |    val viaCall2 = invokeNow(current).title
        |    val delay = forwarded().title
        |    val wrapped = atUse().title
        |    val lateLet = Unit.let(choose).title
        |    val lateRun = run(current).title
        |    val copied = atCreation().title
        |    val swap = { val old = slot; slot = fromBook(book); old }
        |    val lastResult = twice(swap).title
        |    val now = slot.title
        |    val overwrite = { _: Any -> slot = fromAlbum(album) }
        |    val original = slot.also(overwrite).title
        |    val updated = slot.title
        |}
        """.trimMargin()
    val result = replace(file,switches)
    fun verify(owner: String, vararg lines: String) {
        for (line in lines) {
            val offset = switches.lastIndexOf(line)+line.indexOf("title")
            val hit = result.at(path,offset)
            check(hit?.key?.owner==owner) { "Expected $owner at $line, got $hit" }
        }
    }
    verify("Book","val early = current().title","val viaCall = invokeNow(current).title",
        "atCreation().title","twice(swap).title","val now = slot.title",
        "val earlyLet = Unit.let(choose).title","val earlyRun = run(current).title","slot.also(overwrite).title")
    verify("Album","val late = current().title","val viaCall2 = invokeNow(current).title",
        "forwarded().title","atUse().title","val lateLet = Unit.let(choose).title",
        "val lateRun = run(current).title","val updated = slot.title")
    withContext(Dispatchers.EDT) { blocked("displayName","Inferred type of 'slot'") }
    println("[higher] call-local copies, repeated writes and delayed value/cell reads verified")

    val mixed = base + """
        |private val pending = mutableListOf<() -> String>()
        |private fun enqueue(callback: () -> String) { pending.add(callback) }
        |private fun conflict(book: Book, album: Album) {
        |    var slot = fromBook(book)
        |    val sharedRead = { slot.title }
        |    val firstRead = sharedRead()
        |    val escaped = { slot.title }
        |    val synchronous = escaped()
        |    enqueue(escaped)
        |    slot = fromAlbum(album)
        |    pending.removeAt(0)()
        |    val nextRead = invokeNow(sharedRead)
        |}
        """.trimMargin()
    val ambiguous = replace(file,mixed)
    for (name in listOf("sharedRead","escaped")) {
        val offset = mixed.lastIndexOf("val $name = { slot.title")+"val $name = { slot.".length
        val hits = ambiguous.uses.filter { it.file==path && it.start==offset }
        check(ambiguous.at(path,offset)==null && hits.all { it.form==UsageForm.UNCERTAIN } &&
            hits.map { it.key.owner }.toSet()==setOf("Book","Album")) { "Missing possible roots of $name: $hits" }
    }
    withContext(Dispatchers.EDT) { blocked("displayName","Ambiguous") }
    val restored = replace(file,base)
    check(restored.uses.none { it.form==UsageForm.UNCERTAIN })
    println("[higher] shared syntax and escaped callbacks blocked; clean snapshot restored")
}
