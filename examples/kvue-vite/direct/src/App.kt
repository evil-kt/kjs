@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package shelf

@JsExport
fun bookshelf(): dynamic = ShelfVue.definition.vue
