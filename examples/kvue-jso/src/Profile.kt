@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package demo

fun requestHeaders(name: String) = run {
    val headers = dev.kjs.jsDictionary("Accept" to "application/json")
    headers["Content-Type"] = headers.Accept
    headers[name] = "1"
    headers
}

@JsExport
fun profile(name: String, count: Int): dynamic {
    val user = jso(
        "name" to name,
        "active" to true,
        "address" to jso(
            "city" to "Shanghai",
            "postal" to jso("code" to "200000", "verified" to false)
        ),
        "count" to count
    )
    val city: String = user.address.city
    val code: String = user.address.postal.code
    val visits: Int = user.count
    user.address.city = city.uppercase()
    user.address.postal.verified = code.length == 6
    user.count = visits + 1
    return user
}

// Same factory, different fields and a literal Int instead of a parameter.
@JsExport
fun visits(): Int {
    val stats = jso("today" to jso("count" to 7))
    return stats.today.count
}
