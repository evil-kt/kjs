@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package demo

import demo.profile.SummaryKey
import demo.profile.getId
import demo.profile.identity
import demo.profile.read
import demo.profile.summary

@JsExport
fun displayProfile(): String {
    val row = summary()
    val name: String = read(row, SummaryKey.name)
    val id: Double = read(row, SummaryKey.id)
    check(identity(id) == getId(row))
    return "$name #${id.toInt()}"
}
