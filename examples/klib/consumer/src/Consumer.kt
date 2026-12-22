@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package example.consumer

import example.lookup.describe
import example.lookup.field
import example.lookup.preset as defaultBadge
import example.records.preset
import example.records.record

@JsExport
fun run(): String {
    val user = preset()
    val badge = defaultBadge()
    val wrapped = record("profile" to user, "badge" to badge)
    val direct: Int = user.meta.rank
    val selected = field(wrapped.profile, "meta")
    val rank: Int = field(selected, "rank")
    val name: String = field(user, "name")
    val other: Int = field(wrapped.badge.meta, "rank")
    val note: String? = badge.note
    val title: String = describe(user)
    check(name == title)
    check(direct == rank && note == null)
    wrapped.profile.meta.rank = rank + 1
    return "$name/${user.meta.rank} ${badge.code}/$other"
}
