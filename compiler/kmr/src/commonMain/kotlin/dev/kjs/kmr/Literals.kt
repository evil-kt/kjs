package dev.kjs.kmr

private fun hexDigit(n: Int): String {
    val digit = n % 16
    return "0123456789abcdef".substring(digit, digit + 1)
}

/** Preserve UTF-16 code units, including unpaired surrogates in Kotlin strings. */
internal fun quote(text: String): String = buildString {
    append("\"")
    text.forEachIndexed { _, c ->
        when (c) {
            '"' -> append("\\\"")
            '\\' -> append("\\\\")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> {
                val n = c.code
                if (n < 32 || (n >= 55296 && n <= 57343) || n == 8232 || n == 8233) {
                    append("\\u")
                    append(hexDigit(n / 4096))
                    append(hexDigit(n / 256))
                    append(hexDigit(n / 16))
                    append(hexDigit(n))
                } else append(c.toString())
            }
        }
    }
    append("\"")
}
