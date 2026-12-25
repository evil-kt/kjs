@file:OptIn(kotlin.js.ExperimentalJsExport::class)
import local.model.*

@JsExport
fun checkViews(): String {
    val user = fetchUser()
    val peer = fetchPeer()
    val held = arrayOf("first")
    val js = items()
    val length: Double = append(js)
    val list = arrayListOf("one")
    append(list)
    check(length == 2.0 && list.size == 2)
    val normal = "ordinary"
    var destination = wideText()
    val incoming = wideNumber()
    user.address.postal.code = "valid"
    // edits
    return head(held) + user.address.postal.code + peer.address.postal.code
}
