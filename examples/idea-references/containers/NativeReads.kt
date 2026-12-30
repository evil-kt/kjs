package books

import npm.vue.computed
import npm.vue.ref

// Ordinary Kotlin owners should remain native Kotlin usages, with no second
// edit contributed by the projection index.
internal fun nativeReads(book: Book, album: Album): String {
    val books = listOf(book)
    val state = ref(book)
    val selected = computed { state.value }
    val other = ref(album)
    return books.first().title + state.value.title + selected.value.title + other.value.title
}
