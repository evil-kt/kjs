package books

internal fun <T> identity(value: T): T = value
internal fun <T> keep(value: T): T { return value }
