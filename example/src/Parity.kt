@file:OptIn(kotlin.js.ExperimentalJsExport::class)

package demo

import demo.labels.label
import demo.ts.echo
import demo.ts.odd

@JsExport
fun even(n: Double) = if (n == 0.0) true else odd(n - 1.0)

@JsExport
class User(val name: String)

@JsExport
fun roundTrip(user: User): User = echo(user)

@JsExport
fun describe(n: Double): String = label(even(n))
