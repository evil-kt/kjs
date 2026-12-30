package interoperability

class Book(val title: String) {
    fun label(prefix: String): String = prefix + title
}

fun <T> firstOf(values: List<T>): T = values.first()
fun book(title: String) = Book(title)
fun library(): List<Book> = arrayListOf(Book("Book"), Book("Album"))

inline fun <reified T> isItem(value: Any): Boolean = value is T
suspend fun delayedTitle(value: Book) = value.title

private var started = 0
object LibraryState {
    val instance = ++started
}
