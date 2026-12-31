package dev.kjs.kmr

import org.jetbrains.kotlin.ir.expressions.IrCall

private const val syntax = "com.intellij.platform.syntax"
private const val ints = "fleet.com.intellij.multiplatform.util.fastutil.ints"

internal fun syntaxOwner(owner: String): Boolean =
    owner == syntax || owner.startsWith("$syntax.") || owner.startsWith("$ints.")

internal fun syntaxSlot(name: String): String = when {
    name.startsWith("<get-") -> "__syn_get_" + name.removePrefix("<get-").removeSuffix(">")
    name.startsWith("<set-") -> "__syn_set_" + name.removePrefix("<set-").removeSuffix(">")
    else -> "__syn_$name"
}

internal fun Emitter.syntaxApi(): String = dependency("./syntax/api.mjs")

internal fun Emitter.syntaxClass(owner: String): String? = when (owner) {
    "$syntax.util.lexer.FlexAdapter", "$syntax.util.lexer.MergingLexerAdapter",
    "$syntax.util.parser.SyntaxTreeBuilderAdapter", "$ints.Int2IntOpenHashMap" ->
        "${syntaxApi()}.${owner.substringAfterLast('.')}"
    else -> null
}

internal fun Emitter.syntaxCall(site: IrCall, owner: String, name: String, args: List<String>): String {
    val kind = owner.substringAfterLast('.')
    val top = owner in setOf(syntax, "$syntax.parser", "$syntax.lexer")
    val receiver = if (top) "null" else args.first()
    val values = if (top) args else args.tail()
    val base = site.superQualifierSymbol != null
    return "${syntaxApi()}.call(${quote(kind)},${quote(name)},$receiver,[${values.joinToString()}],$base)"
}
