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
    // The contract block describes call-site effects and has no runtime body.
    if (!target.inSource() && qualified(target.parent) == "kotlin.contracts" && target.id == "contract") return "undefined"
    if (qualified(target.parent) == "kotlin.sequences" && target.id == "sequence") {
        val lambda = e.arguments.singleOrNull() as? IrFunctionExpression ?: out.fail(e, "Sequence builder must be a lambda")
        return "__sequence(function* " + Body(out, lambda.function, this, generator = true).function() + ")"
    }
    if (generator && qualified(target.parent) == "kotlin" && target.id == "let") {
        val action = e.arguments.getOrNull(1) as? IrFunctionExpression
        val value = e.arguments.firstOrNull()
        if (action != null && value != null) {
            val code = Body(out, action.function, this, generator = true).function()
            return "(yield* (function* $code)(${expression(value)}))"
        }
    }
    val args = arguments(e)
    val all = args.joinToString()
    val rest = args.tail().joinToString()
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
            val reference = if (owner == null) (property?.let { out.external(it) } ?: out.external(target))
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
    fun arg(i: Int) = args.getOrNull(i) ?: out.fail(e, "Missing argument $i for $owner.$name")
    val a = args.getOrNull(0) ?: "undefined"
    val b = args.getOrNull(1) ?: "undefined"
    val all = args.joinToString()
    val rest = args.tail().joinToString()
    fun binary(op: String) = "(${arg(0)} $op ${arg(1)})"
    fun unsupported(): Nothing = out.fail(e, "Unlinked call $owner.$name")
    if (syntaxOwner(owner)) return out.syntaxCall(e, owner, name, args)
    if (isKmrPackage(owner)) return out.libraryCall(e, owner, name, args)
    if (owner == "kotlinx.collections.immutable") return when (name) {
        "persistentMapOf" -> "new __Map($a ?? [])"
        "persistentSetOf" -> "new __Set($a ?? [])"
        "persistentListOf" -> "Array.from($a ?? [])"
        else -> unsupported()
    }
    if (owner.startsWith("kotlinx.collections.immutable.")) return when (name) {
        "putting", "adding", "removing" -> "__persistent(${quote(name)}, $all)"
        "<get-keys>" -> "new __Set(($a).keys())"
        "<get-entries>" -> "new __Set(($a).entries())"
        "get" -> "((m,k)=>m.has(k) ? m.get(k) : null)($all)"
        else -> unsupported()
    }
    if (!owner.startsWith("kotlin.") && owner != "kotlin") unsupported()
    if (owner == "kotlin.Comparator" && name == "compare") return "($a)($rest)"
    if (owner == "kotlin.Throwable" && name == "<get-message>") return "(($a).message ?? null)"
    if (owner == "kotlin.text.Regex.Companion" && name == "escape") return "__escapePattern($b)"
    if (owner == "kotlin.text.Regex" && name == "replace") return "__regexReplace($all)"
    if (owner == "kotlin.text.MatchResult" && name == "<get-range>") return "($a).range"
    if (owner in setOf("kotlin.UByte", "kotlin.UShort", "kotlin.UInt")) {
        if (name == "toByte") return "((Number($a) << 24) >> 24)"
        if (name == "toShort") return "((Number($a) << 16) >> 16)"
        if (name == "toInt") return "(Number($a) | 0)"
    }
    if (owner == "kotlin.math" && name in setOf("min","max")) return "Math.$name($all)"
    if (owner == "kotlin.Enum" && name == "compareTo") return "__compare(($a).ordinal, ($b).ordinal)"
    if (owner == "kotlin.ULong" && name == "toLong") return "BigInt.asIntN(64,$a)"
    if (owner in setOf("kotlin.UInt","kotlin.UShort","kotlin.UByte") && name == "toLong") return "BigInt($a)"
    if (owner == "kotlin.text.Regex" && name in setOf("matches","findAll","find","containsMatchIn")) return "($a).$name($rest)"
    if (owner == "kotlin.text.MatchResult" && name == "<get-groupValues>") return "($a).groupValues"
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
        "TODO" -> "__fail('An operation is not implemented' + ${if (args.isEmpty()) "''" else "': ' + $a"})"
        "let", "with" -> "__let($all)"
        "apply", "also" -> "__also($all)"
        "takeIf" -> "__take($a, $b, true)"
        "takeUnless" -> "__take($a, $b, false)"
        "run" -> if (args.size == 1) "($a)()" else "__let($all)"
        "repeat" -> "__repeat($all)"
        "maxOf" -> "Math.max($all)"
        "minOf" -> "Math.min($all)"
        "lazy" -> "__lazyValue($all)"
        "lazyOf" -> "__initialized($a)"
        "getValue" -> if (target.parameters.first().type.className() == "kotlin.Lazy")
            "((lazy) => lazy.value)($all)" else unsupported()
        "byteArrayOf", "intArrayOf", "shortArrayOf", "longArrayOf", "floatArrayOf", "doubleArrayOf",
        "booleanArrayOf", "charArrayOf" -> "__primitive(${quote(e.type.className()!!)}, $a ?? [])"
        "arrayOfNulls" -> "__markArray(new Array($a).fill(null))"
        "arrayOf" -> "__markArray($a ?? [])"
        "emptyArray" -> "__markArray([])"
        "to" -> "[$all]"
        "toString" -> "__str($a)"
        "hashCode" -> "__hash($a)"
        "isFinite" -> "Number.isFinite($a)"
        "<get-code>" -> "($a).charCodeAt(0)"
        "asDynamic", "unsafeCast" -> a
        "<get-undefined>" -> "undefined"
        "jsTypeOf" -> "typeof ($a)"
        else -> unsupported()
    }
    if (owner.endsWith(".Companion") && owner.removeSuffix(".Companion") in numericCompanions &&
        name.startsWith("<get-") && name.endsWith(">")) {
        val key = name.removePrefix("<get-").removeSuffix(">")
        return "($a)[${quote(key)}]"
    }
    if (owner == "kotlin.properties.Delegates" && name == "notNull") return "($a).notNull()"
    if (owner in setOf("kotlin.properties.ReadOnlyProperty", "kotlin.properties.ReadWriteProperty") &&
        name in setOf("getValue", "setValue")) return "($a).$name($rest)"
    if (owner == "kotlin.reflect.KClass") return when (name) {
        "<get-simpleName>" -> "(($a).__kotlinName?.split('.').at(-1) ?? null)"
        "<get-qualifiedName>" -> "(($a).__kotlinName ?? null)"
        else -> unsupported()
    }
    if (owner == "kotlin.Lazy") return when (name) {
        "<get-value>" -> "($a).value"
        "isInitialized" -> "($a).isInitialized()"
        else -> unsupported()
    }
    if (owner == "kotlin.Char") return when (name) {
        "rangeTo" -> "__chars($all)"
        "minus" -> "(($a).charCodeAt(0) - ($b).charCodeAt(0))"
        "compareTo" -> "__compare($all)"
        "toString" -> a
        "equals" -> "__eq($all)"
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
    if ((owner == "kotlin.String" || owner == "kotlin.Comparable") && name == "compareTo")
        return "__compare($all)"
    if (owner == "kotlin.String" && name == "plus") return "($a + __str($b))"
    if (owner in numeric) {
        val types = e.arguments.map { it?.type?.className() }
        return numericExpression(owner, name, e.type.className(), args, types) ?: unsupported()
    }
    return collection(e, target, owner, name, args) ?: unsupported()
}

private val numeric = setOf("kotlin.Int", "kotlin.Long", "kotlin.Short", "kotlin.Byte",
    "kotlin.Float", "kotlin.Double", "kotlin.Number")
