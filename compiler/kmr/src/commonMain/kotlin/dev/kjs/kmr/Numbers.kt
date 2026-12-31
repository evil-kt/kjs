package dev.kjs.kmr

/** Numeric lowering is shared by the Wasm compiler and the self-compilation probe. */
internal fun numericExpression(
    owner: String, name: String, type: String?, args: List<String>, operandTypes: List<String?>
): String? {
    val a = args.first()
    val all = args.joinToString()
    val long = type == "kotlin.Long"
    fun operand(i: Int): String {
        val raw = args[i]
        val source = operandTypes[i]
        return when {
            long && source != "kotlin.Long" -> "BigInt($raw)"
            !long && source == "kotlin.Long" -> "Number($raw)"
            else -> raw
        }
    }
    val left = operand(0)
    fun op(token: String) = "($left $token ${operand(1)})"
    val raw = when (name) {
        "plus" -> op("+")
        "minus" -> op("-")
        "times" -> if (type == "kotlin.Int") "Math.imul($all)" else op("*")
        "div" -> if (type == "kotlin.Int") "__div($all)" else op("/")
        "rem" -> if (type == "kotlin.Int") "__rem($all)" else op("%")
        "and" -> op("&")
        "or" -> op("|")
        "xor" -> op("^")
        "inv" -> "(~$left)"
        "shl" -> if (long) "($left << BigInt(${args[1]} & 63))" else op("<<")
        "shr" -> if (long) "($left >> BigInt(${args[1]} & 63))" else op(">>")
        "ushr" -> if (long) "(BigInt.asUintN(64, $left) >> BigInt(${args[1]} & 63))" else op(">>>")
        "unaryMinus" -> "(-$left)"
        "unaryPlus" -> left
        "inc" -> "($left + ${if (long) "1n" else "1"})"
        "dec" -> "($left - ${if (long) "1n" else "1"})"
        "toLong" -> return if (owner == "kotlin.Long") a else "((x) => typeof x === 'bigint' ? x : BigInt(Math.trunc(x)))($a)"
        "toInt" -> return if (owner == "kotlin.Long") "Number(BigInt.asIntN(32, $a))" else "__int($a)"
        "toByte" -> return "((Number($a) << 24) >> 24)"
        "toShort" -> return "((Number($a) << 16) >> 16)"
        "toDouble" -> return "Number($a)"
        "toFloat" -> return "Math.fround(Number($a))"
        "toChar" -> return "String.fromCharCode(Number($a))"
        "rangeTo" -> return "__range($all, true)"
        "rangeUntil" -> return "__range($all, false)"
        "compareTo" -> return "__compare($all)"
        else -> return null
    }
    return when (type) {
        "kotlin.Int" -> "($raw | 0)"
        "kotlin.Long" -> "BigInt.asIntN(64, $raw)"
        "kotlin.Float" -> "Math.fround($raw)"
        else -> raw
    }
}
