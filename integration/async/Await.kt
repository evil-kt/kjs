@file:OptIn(kotlin.js.ExperimentalJsExport::class)

import kotlin.js.Promise
import local.api.*

@JsExport suspend fun demo(): String {
    val p = read(1.0)
    val q = read(2.0)
    val a = p.await()
    val title: String = a.title
    val author = q.await().author.name
    val checked: String = read(3.0).then { it.author.name }.catch { "failed" }.finally { }.await()
    val saved: Promise<Book> = first
    val typed: Request<Book> = read(4.0)
    check(saved.await().id == 1.0 && typed.await().id == 4.0)
    check(maybe(false)?.await() == null && optional(false).await() == null)
    val n: Int = tag(1).await().key
    val generic: String = wrapped(pass(first)).await().title
    check(like().await().title == title)
    val lowered = runCatching { fail("wrong").await() }.exceptionOrNull()
    check(lowered is PromiseRejection && lowered.reason == "wrong")
    check(runCatching { failError().await() }.exceptionOrNull()?.message == "err")
    return title + author + checked + n + generic
}

@JsExport fun direct() = read(10.0)
@JsExport suspend fun done() = read(10.0).await()

@JsExport suspend fun deep(): String {
    val x: String = read(1.0).then { read(2.0) }.await().title
    val y: String = read(1.0).then { like() }.await().author.name
    val a: String = like().then { read(3.0) }.await().title
    return x + y + a
}

@JsExport suspend fun chain(): String {
    val p: Promise<Book> = read(1.0).then { read(2.0) }
    val x = p.then { read(1.0).await().title }.await()
    val y = read(3.0).then { read(4.0) }.then { it.title }.await()
    return x + y
}

@JsExport suspend fun recovery(): String {
    val original: String = read(1.0).catch { throw it }.await().title
    val nullable: String? = read(2.0).catch { null }.await()?.title
    val other: String = read(3.0).catch { read(4.0) }.await().title
    val thenable: String = like().then({ it.title }, { "failed" }).await()
    val recovered: String = failError().catch { "recovered" }.await()
    return original + nullable + other + thenable + recovered
}

private suspend fun upper(book: Book): String = read(book.id).await().title.uppercase()
private fun lower(book: Book): String = book.title.lowercase()
private suspend fun rejected(error: Throwable): String = error.message ?: "missing"
private suspend fun finish() {
    read(2.0).await()
    js("globalThis.finished = true")
}

@JsExport suspend fun references(): String {
    val stored: suspend (Book) -> String = ::upper
    val a: Promise<String> = first.then(::upper)
    val b: Promise<String> = first.then(stored)
    val c: Promise<String> = first.then(::lower)
    val d = failError().catch(::rejected).finally(::finish)
    val e = first.then(::upper, ::rejected)
    val f = like().then(::upper)
    return a.await() + b.await() + c.await() + d.await() + e.await() + f.await()
}

@JsExport suspend fun timing(): String {
    val a = delayed(1.0)
    val b = delayed(2.0)
    val value = a.await() + b.await()
    check(hostile().await().title == "First")
    val empty = runCatching { failNull().await() }.exceptionOrNull()
    check(empty is PromiseRejection && empty.reason === null)
    val missing = runCatching { failUndefined().await() }.exceptionOrNull()
    check(missing is PromiseRejection && missing.reason === js("undefined"))
    val bad = runCatching { failError().await() }.exceptionOrNull()
    check(bad is Throwable && bad.message == "err")
    val typed: Book = fromThenable(first).await()
    return value + typed.title
}
