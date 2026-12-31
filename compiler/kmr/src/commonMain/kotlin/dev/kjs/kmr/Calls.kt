package dev.kjs.kmr

import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.types.*

internal fun Body.call(e: IrCall): String {
    val symbol = e.symbol.owner
    val target = symbol.implementation()
    val property = target.correspondingPropertySymbol?.owner
    val owner = target.parent as? IrClass
    if (qualified(target.parent) == "kotlin.sequences" && target.id == "sequence") {
        val lambda = e.arguments.singleOrNull() as? IrFunctionExpression ?: out.fail(e, "Sequence builder must be a lambda")
        return "__sequence(function* " + Body(out, lambda.function, this, generator = true).function() + ")"
    }
    val args = arguments(e)
    val all = args.joinToString()
    val rest = args.drop(1).joinToString()
    if (owner?.kind == ClassKind.ENUM_CLASS && target.origin == IrDeclarationOrigin.ENUM_CLASS_SPECIAL_MEMBER) {
        val type = out.name(owner)
        return when (target.id) {
            "<get-entries>" -> "$type.entries"
            "values" -> "$type.entries.slice()"
            "valueOf" -> "$type.valueOf($all)"
            else -> out.fail(e, "Enum member ${target.id}")
        }
    }
    if (target.inSource()) {
        if (target.isExternal || owner?.isExternal == true) {
            val reference = if (owner == null) out.external(property ?: target)
                else "(${args.first()})[${quote(property?.id ?: target.id)}]"
            return when {
                property == null -> "$reference(${if (owner == null) all else rest})"
                target == property.setter -> "($reference = ${args.last()})"
                else -> reference
            }
        }
        if (owner == null || target.dispatchReceiverParameter == null) return "${out.name(target)}($all)"
        val key = out.slot(symbol)
        return if (e.superQualifierSymbol != null)
            "${out.name(owner)}.prototype.$key.call($all)"
        else "(${args.first()}).$key($rest)"
    }
    return builtin(e, target, args)
}

private fun Body.builtin(e: IrCall, target: IrSimpleFunction, args: List<String>): String {
    val owner = qualified(target.parent)
    val name = target.id
    fun arg(i: Int) = args.getOrElse(i) { out.fail(e, "Missing argument $i for $owner.$name") }
    val a = args.getOrNull(0) ?: "undefined"
    val b = args.getOrNull(1) ?: "undefined"
    val all = args.joinToString()
    val rest = args.drop(1).joinToString()
    fun binary(op: String) = "(${arg(0)} $op ${arg(1)})"
    fun unsupported(): Nothing = out.fail(e, "Unlinked call $owner.$name")
    if (!owner.startsWith("kotlin.") && owner != "kotlin") unsupported()
    if (owner == "kotlin.internal.ir") return when (name) {
        "EQEQ" -> "__eq($all)"
        "EQEQEQ" -> binary("===")
        "less" -> binary("<")
        "greater" -> binary(">")
        "lessOrEqual" -> binary("<=")
        "greaterOrEqual" -> binary(">=")
        "CHECK_NOT_NULL" -> "__notNull($a)"
        "noWhenBranchMatchedException" -> "__fail('No matching branch')"
        else -> unsupported()
    }
    if (owner == "kotlin.internal" && name == "throwNoWhenBranchMatchedException")
        return "__fail('No matching branch')"
    if (owner == "kotlin.io" && name in setOf("print", "println")) {
        val value = if (args.isEmpty()) "''" else "__str($a)"
        return if (name == "println") "console.log($value)" else "process.stdout.write($value)"
    }
    if (owner == "kotlin" || owner == "kotlin.js") return when (name) {
        "check", "require" -> "__check($a, $b, ${quote(if (name == "check") "Check failed." else "Failed requirement.")})"
        "checkNotNull", "requireNotNull" -> "__notNull($all)"
        "error" -> "__fail($a)"
        "let", "with" -> "__let($all)"
        "apply", "also" -> "__also($all)"
        "takeIf" -> "__take($a, $b, true)"
        "takeUnless" -> "__take($a, $b, false)"
        "run" -> if (args.size == 1) "($a)()" else "__let($all)"
        "repeat" -> "__repeat($all)"
        "arrayOf" -> "__markArray($a ?? [])"
        "emptyArray" -> "__markArray([])"
        "to" -> "[$all]"
        "toString" -> "__str($a)"
        "isFinite" -> "Number.isFinite($a)"
        "<get-code>" -> "($a).charCodeAt(0)"
        "asDynamic", "unsafeCast" -> a
        "<get-undefined>" -> "undefined"
        "jsTypeOf" -> "typeof ($a)"
        else -> unsupported()
    }
    if (owner.startsWith("kotlin.reflect.K") && name in setOf("get", "set"))
        return "($a).$name($rest)"
    if (owner.startsWith("kotlin.reflect.K") && name == "<get-name>") return "($a).name"
    if (owner.startsWith("kotlin.Function") && name == "invoke") return "($a)($rest)"
    when (name) {
        "equals" -> return "__eq($all)"
        "hashCode" -> return "__hash($a)"
        "toString" -> return "__str($a)"
        "not" -> return "(!$a)"
        "<get-length>" -> return "($a).length"
        "<get-name>" -> if (owner == "kotlin.Enum") return "($a).name"
        "<get-ordinal>" -> if (owner == "kotlin.Enum") return "($a).ordinal"
    }
    if (owner == "kotlin.String" && name == "plus") return "($a + __str($b))"
    if (owner in numeric) {
        val type = e.type.className()
        val long = type == "kotlin.Long"
        fun operand(i: Int): String {
            val raw = arg(i)
            val source = e.arguments[i]?.type?.className()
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
            "unaryMinus" -> "(-$left)"
            "unaryPlus" -> left
            "inc" -> "($left + ${if (long) "1n" else "1"})"
            "dec" -> "($left - ${if (long) "1n" else "1"})"
            "toLong" -> return if (owner == "kotlin.Long") a else "BigInt(Math.trunc($a))"
            "toInt" -> return if (owner == "kotlin.Long") "Number(BigInt.asIntN(32, $a))" else "__int($a)"
            "toByte" -> return "((Number($a) << 24) >> 24)"
            "toShort" -> return "((Number($a) << 16) >> 16)"
            "toDouble" -> return "Number($a)"
            "toFloat" -> return "Math.fround(Number($a))"
            "toChar" -> return "String.fromCharCode(Number($a))"
            "rangeTo" -> return "__range($all, true)"
            "compareTo" -> return "__compare($all)"
            else -> unsupported()
        }
        return when (type) {
            "kotlin.Int" -> "($raw | 0)"
            "kotlin.Long" -> "BigInt.asIntN(64, $raw)"
            "kotlin.Float" -> "Math.fround($raw)"
            else -> raw
        }
    }
    return collection(e, target, owner, name, args) ?: unsupported()
}

private val numeric = setOf("kotlin.Int", "kotlin.Long", "kotlin.Short", "kotlin.Byte",
    "kotlin.Float", "kotlin.Double", "kotlin.Number")
