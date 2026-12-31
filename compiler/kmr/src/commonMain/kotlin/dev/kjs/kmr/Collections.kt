package dev.kjs.kmr

import org.jetbrains.kotlin.ir.declarations.IrSimpleFunction
import org.jetbrains.kotlin.ir.expressions.IrCall
import org.jetbrains.kotlin.ir.types.*
import kotlin.text.removeSuffix

/**
 * Selected JS operations for the Kotlin collection declarations supplied by
 * KMR. Resolve the overload from the bound declaration, not JS argument shapes.
 */
internal fun Body.collection(call: IrCall, target: IrSimpleFunction, owner: String, name: String,
                             args: List<String>): String? {
    val a = args.getOrNull(0) ?: "undefined"
    val b = args.getOrNull(1) ?: "undefined"
    val c = args.getOrNull(2) ?: "undefined"
    val all = args.joinToString()
    val rest = args.tail().joinToString()
    val output = call.type.className()
    val receiver = target.parameters.firstOrNull()?.type?.className()
    val multi = target.parameters.lastOrNull()?.name?.asString() in setOf("elements", "map", "pairs")
    val factory = if (target.parameters.isEmpty()) "[]" else if (target.parameters.first().varargElementType != null)
        "($a ?? [])" else "[$all]"
    fun array(expr: String) = when (output) {
        "kotlin.collections.Set", "kotlin.collections.MutableSet" -> "new __Set($expr)"
        "kotlin.collections.Map", "kotlin.collections.MutableMap" -> "new __Map($expr)"
        else -> expr
    }
    if (owner == "kotlin.collections.MutableListIterator" && name in setOf("add", "remove", "set"))
        return "($a).$name($rest)"
    if (owner == "kotlin.collections" || owner == "kotlin.sequences") {
        return when (name) {
            "listOf", "mutableListOf", "arrayListOf", "emptyList" -> factory
            "List", "MutableList" -> "((n,f) => Array.from(new Array(n), (_,i) => f(i)))($all)"
            "sequenceOf" -> "((xs) => __sequence(function*() { yield* xs; }))($factory)"
            "listOfNotNull" -> "$factory.filter(x => x != null)"
            "emptySet", "setOf", "mutableSetOf", "hashSetOf", "linkedSetOf" -> "new __Set($factory)"
            "emptyMap", "mapOf", "mutableMapOf", "hashMapOf", "linkedMapOf" -> "new __Map($factory)"
            "buildList", "buildSet", "buildMap" -> {
                val empty = when (name) { "buildMap" -> "new __Map()"; "buildSet" -> "new __Set()"; else -> "[]" }
                "__also($empty, ${args.last()})"
            }
            "component1" -> "__at($a, 0)"
            "component2" -> "__at($a, 1)"
            "component3" -> "__at($a, 2)"
            "component4" -> "__at($a, 3)"
            "component5" -> "__at($a, 4)"
            "toPair" -> "[...$a]"
            "get" -> "((m,k) => m.has(k) ? m.get(k) : null)($all)"
            "getValue" -> "__value($all)"
            "asSequence" -> "((xs) => __sequence(function*() { yield* xs; }))($a)"
            "generateSequence" -> "__generate($all)"
            "reversed" -> "Array.from($a).reverse()"
            "asReversed" -> "__reverseView($a)"
            "partition" -> "__partition($all)"
            "intersect" -> "__intersect($all)"
            "sumOf" -> "__sumOf($all)"
            "reduceOrNull" -> "__reduce($all)"
            "indexOf" -> "__listIndex($all,false)"
            "indexOfFirst" -> "__indexWhere($all)"
            "takeLast" -> "__takeLast($all)"
            "mapKeysTo", "mapValuesTo" -> "__copyMap(${quote(name)}, $all)"
            "addAll" -> "__addAll($all)"
            "sortBy" -> "((xs,f) => { xs.sort((x,y)=>__compare(f(x),f(y))) })($all)"
            "maxWithOrNull" -> "__best($all)"
            "maxOrNull" -> "__best($a,__compare)"
            "minByOrNull" -> "__minBy($all)"
            "isNullOrEmpty" -> "((xs) => xs == null || __size(xs) === 0)($a)"
            "toIntArray", "toByteArray", "toShortArray", "toLongArray",
            "toCharArray", "toBooleanArray", "toFloatArray", "toDoubleArray" ->
                "__primitive(${quote(call.type.className()!!)}, Array.from($a))"
            "contentEquals" -> "__contentsEqual($all)"
            "contentHashCode" -> "__contentHash($a)"
            "getOrPut" -> "__getOrPut($all)"
            "getOrNull" -> "((xs,i)=> i >= 0 && i < __size(xs) ? __at(xs,i) : null)($all)"
            "set" -> "void ($a).set($rest)"
            "contains" -> "__contains($all)"
            "iterator" -> "__iterator($a)"
            "<get-indices>" -> "__range(0, ($a).length, false)"
            "<get-lastIndex>" -> "(($a).length - 1)"
            "toList", "toMutableList", "asList" -> "Array.from($a)"
            "filterNotNull" -> "Array.from($a).filter(x => x != null)"
            "copyInto" -> "__copyInto($all)"
            "removeLast" -> "__pop($a, true)"
            "copyOf" -> "__copyOf($all)"
            "copyOfRange" -> "__copyRange($all)"
            "toTypedArray" -> "__markArray(Array.from($a))"
            "toSet", "toMutableSet" -> "new __Set($a)"
            "toMap", "toMutableMap" -> "new __Map($a)"
            "toCollection" -> "__collect($a, $b)"
            "plus" -> if (owner == "kotlin.sequences") "__concatSequence($all)" else array("([...$a, ${if (multi) "..." else ""}$b])")
            "minus" -> array("__minus($all, $multi, ${receiver?.endsWith("Set") == true})")
            "plusAssign" -> if (multi) "void __addAll($all)" else "void __add($all)"
            "isEmpty" -> "(__size($a) === 0)"
            "isNotEmpty" -> "(__size($a) !== 0)"
            "orEmpty" -> "($a ?? ${array("[]")})"
            "ifEmpty" -> "((xs,f) => __size(xs) ? xs : f())($all)"
            "forEach" -> "__each($all)"
            "forEachIndexed" -> "__each($all, true)"
            "map", "mapNotNull", "mapIndexed", "mapIndexedNotNull", "filter", "filterNot", "flatMap", "flatMapIndexed", "onEach",
            "distinct", "distinctBy", "flatten", "withIndex" ->
                if (owner == "kotlin.sequences") "__lazy(${quote(name)}, $a, $b)"
                else "__transform(${quote(name)}, $a, $b)"
            "filterTo" -> if (output?.endsWith("Map") == true) "__copyMap('filterTo', $all)" else "__collect(__transform('filter', $a, $c), $b)"
            "mapTo", "mapNotNullTo" -> "__collect(__transform(${quote(name.removeSuffix("To"))}, $a, $c), $b)"
            "filterIsInstance" -> {
                val t = call.typeArguments.firstOrNull() ?: out.fail(call, "Missing reified collection type")
                val f = if (owner == "kotlin.sequences") "__lazy" else "__transform"
                "$f('filter', $a, x => ${typeTest(t, "x")})"
            }
            "all", "none", "any", "count", "first", "firstOrNull", "last", "lastOrNull",
            "find", "single", "singleOrNull", "firstNotNullOfOrNull" -> "__query(${quote(name)}, $a, $b)"
            "zip" -> "__zip($all)"
            "fold" -> "__fold($all)"
            "associate", "associateBy", "associateWith", "groupBy", "mapValues", "mapKeys", "filterValues", "filterKeys" ->
                "__associate(${quote(name)}, $all)"
            "joinTo" -> "__joinTo($all)"
            "joinToString" -> "__join($all)"
            "drop" -> "__drop($all)"
            "take", "dropLast" -> "__slice($all, ${name == "dropLast"})"
            "sorted" -> "Array.from($a).sort(__compare)"
            "sortedBy", "sortedByDescending" -> "__sortBy($all, ${if (name == "sortedBy") 1 else -1})"
            "sortedWith" -> "Array.from($a).sort($b)"
            "binarySearch", "binarySearchBy" -> "__search($all)"
            "sum" -> "Array.from($a).reduce((a,x) => a + x, 0)"
            else -> null
        }
    }
    if (owner == "kotlin.text") return when (name) {
        "forEachIndexed" -> "__charEach($all)"
        "iterator" -> "__iterator(($a).split(''))"
        "buildString" -> "__builder($a)"
        "appendLine" -> "($a).append($b).append('\\n')"
        "replace" -> if (target.parameters.getOrNull(1)?.type?.className() == "kotlin.text.Regex") "__regexReplace($b,$a,$c)"
            else "__replace($all)"
        "map" -> "($a).split('').map($b)"
        "prependIndent" -> "__prepend($all)"
        "trimIndent" -> "__trimIndent($a)"
        "trim", "trimStart", "trimEnd" -> "__trim($a,${quote(name)},$b)"
        "split" -> "__split($all)"
        "padStart" -> "__pad($all)"
        "isSurrogate" -> "/[\\ud800-\\udfff]/.test($a)"
        "isISOControl" -> "/[\\x00-\\x1f\\x7f-\\x9f]/.test($a)"
        "lines" -> "($a).split(/\\r\\n?|\\n/)"
        "replaceIndent" -> "__replaceIndent($all)"
        "toString" -> "($a).toString($b)"
        "isLetterOrDigit" -> "__letterOrDigit($a)"
        "all", "any", "none", "first", "firstOrNull", "last", "lastOrNull" ->
            "__query(${quote(name)}, ($a).split(''), $b)"
        "isWhitespace" -> "__whitespace($a)"
        "isHighSurrogate" -> "__surrogate($a, 0xd800)"
        "isLowSurrogate" -> "__surrogate($a, 0xdc00)"
        "<get-lastIndex>" -> "(($a).length - 1)"
        "<get-indices>" -> "__range(0, ($a).length, false)"
        "indexOf" -> "__index($all)"
        "lastIndexOf" -> "__lastIndex($all)"
        "regionMatches" -> "__region($all)"
        "isNullOrEmpty" -> "(!($a)?.length)"
        "isUpperCase" -> "/\\p{Uppercase}/u.test($a)"
        "isDigit" -> "/\\p{Nd}/u.test($a)"
        "isLetter" -> "/\\p{L}/u.test($a)"
        "removeSuffix" -> "((x,s)=>x.endsWith(s)?x.slice(0,x.length-s.length):x)($all)"
        "isBlank" -> "(($a).trim().length === 0)"
        "isNotBlank" -> "(($a).trim().length !== 0)"
        "isNullOrBlank" -> "(!($a)?.trim())"
        "isEmpty" -> "(($a).length === 0)"
        "isNotEmpty" -> "(($a).length !== 0)"
        "startsWith", "endsWith", "contains" -> "__match(${quote(if (name == "contains") "includes" else name)}, $all)"
        "removeSurrounding" -> "__removeSurrounding($all)"
        "replaceFirst" -> "__replaceFirst($all)"
        "toRegex" -> "__regex($a)"
        "drop" -> "((s,n)=>n < 0 ? __fail('Negative count') : s.slice(n))($all)"
        "dropLast" -> "((s,n)=>n < 0 ? __fail('Negative count') : s.slice(0,Math.max(0,s.length-n)))($all)"
        "toIntOrNull" -> "__integral($a,$b,32,false,true)"
        "toInt" -> "__integral($a,$b)"
        "toByte" -> "__integral($a,$b,8)"
        "toLong" -> "__integral($a,$b,64)"
        "toULong" -> "__integral($a,$b,64,true)"
        "toDouble" -> "__floating($a)"
        "toFloat" -> "Math.fround(__floating($a))"
        "removePrefix" -> "((x,p)=>x.startsWith(p)?x.slice(p.length):x)($all)"
        "substring" -> "($a).substring($rest)"
        "decodeToString" -> "__decode($all)"
        "lineSequence" -> "($a).split(/\\r\\n?|\\n/)"
        "substringAfterLast", "substringBeforeLast", "substringAfter", "substringBefore" ->
            "__substring(${name.endsWith("Last")}, ${name.startsWith("substringAfter")}, $all)"
        "uppercase" -> "($a).toUpperCase()"
        "replaceFirstChar" -> "((s,f) => s ? f(s[0]) + s.slice(1) : s)($all)"
        "uppercaseChar" -> "__upperChar($a)"
        "forEach" -> "((s,f) => __charEach(s, (_,c) => f(c)))($all)"
        "lowercase" -> "($a).toLowerCase()"
        "toCharArray" -> "__markArray(($a).split(''))"
        "concatToString" -> "($a).join('')"
        "orEmpty" -> "($a ?? '')"
        "ifBlank", "ifEmpty" -> "((x,f) => ${if (name == "ifBlank") "x.trim()" else "x"} ? x : f())($all)"
        "take" -> "($a).slice(0, $b)"
        else -> null
    }
    val map = owner.substringAfterLast('.').endsWith("Map")
    return when (name) {
        "step" -> "__step($all)"
        "<get-last>" -> "($a).last"
        "yieldAll" -> if (owner == "kotlin.sequences.SequenceScope" && generator) "(yield* $b)" else null
        "addFirst" -> "void ($a).unshift($b)"
        "putAll" -> "__putAll($all)"
        "setValue" -> "($a).setValue($b)"
        "retainAll", "removeAll" -> "__retain($all, ${name == "retainAll"})"
        "coerceAtLeast" -> "Math.max($all)"
        "indexOf", "lastIndexOf" -> "__listIndex($all, ${name == "lastIndexOf"})"
        "listIterator" -> "__listIterator($all)"
        "subList", "subSequence" -> "($a).slice($rest)"
        "downTo" -> "__range($a, $b, true, -1)"
        "until" -> "__range($a, $b, false)"
        "append" -> if (owner in setOf("kotlin.text.StringBuilder", "kotlin.text.Appendable")) "($a).append($rest)" else null
        "compareBy" -> "__compareBy($a)"
        "yield" -> if (owner == "kotlin.sequences.SequenceScope" && generator) "(yield $b)" else null
        "get" -> if (map) "((m,k) => m.has(k) ? m.get(k) : null)($all)" else "__at($all)"
        "set" -> if (map) "void ($a).set($rest)" else "__set($all)"
        "put" -> "__put($all)"
        "removeAt" -> "__removeAt($all)"
        "remove" -> if (map) "__remove($all)" else "__discard($all)"
        "clear" -> if (owner == "kotlin.text.StringBuilder") "($a).clear()" else "__clear($a)"
        "add" -> "__add($all)"
        "addLast" -> "void __add($all)"
        "addAll" -> "__addAll($all)"
        "removeFirst", "removeLast" -> "__pop($a, ${name == "removeLast"})"
        "last", "first" -> "__query(${quote(name)}, $a)"
        "contains", "containsKey" -> if (owner in setOf("kotlin.ranges.IntRange", "kotlin.ranges.LongRange", "kotlin.ranges.CharRange"))
            "((r,x)=>r.first<=x&&x<=r.last)($a, $b)" else "__contains($all)"
        "containsAll" -> "((xs,ys)=>Array.from(ys).every(y=>__contains(xs,y)))($all)"
        "iterator" -> "__iterator($a)"
        "nextByte", "nextInt", "nextShort", "nextLong", "nextFloat", "nextDouble",
        "nextChar", "nextBoolean" -> "($a).next()"
        "hasNext", "next" -> "($a).$name()"
        "<get-size>" -> "__size($a)"
        "<get-keys>" -> "new __Set(($a).keys())"
        "<get-entries>" -> "new __Set(__mapEntries($a))"
        "<get-values>" -> "Array.from(($a).values())"
        "component1", "<get-index>", "<get-first>", "<get-key>" -> "($a)[0]"
        "component2", "<get-second>", "<get-value>" -> "($a)[1]"
        "component3", "<get-third>" -> "($a)[2]"
        "isEmpty" -> "(__size($a) === 0)"
        "isNotEmpty" -> "(__size($a) !== 0)"
        else -> null
    }
}
