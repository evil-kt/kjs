package dev.evilkt.kmr.syntax

import com.intellij.platform.syntax.SyntaxElementType
import com.intellij.platform.syntax.element.SyntaxTokenTypes
import com.intellij.platform.syntax.lexer.TokenList
import org.jetbrains.kotlin.kmp.lexer.KtTokens
import org.jetbrains.kotlin.kmp.parser.KtNodeTypes
import org.jetbrains.kotlin.kmp.tree.LightNode
import org.jetbrains.kotlin.kmp.tree.LightSyntaxTree

// The JS scanner and this raw FIR builder have independent syntax-api class
// identities. Rebind by the stable ids defined in the Kotlin grammar.
private fun rebind(key: dynamic): SyntaxElementType = when (key) {
    "WHITE_SPACE" -> SyntaxTokenTypes.WHITE_SPACE
    "BAD_CHARACTER" -> SyntaxTokenTypes.BAD_CHARACTER
    "ERROR_ELEMENT" -> SyntaxTokenTypes.ERROR_ELEMENT
    else -> {
        val id = key as Int
        if (id > 0) KtTokens.registeredType(id) else KtNodeTypes.registeredType(-id)
    }
}

internal actual fun parseForFir(text: String): ParsedKotlin {
    val data = parseSource(text)
    val typeIds: Array<dynamic> = data.types
    val tokenIds: Array<dynamic> = data.tokens
    val tokenTypes = Array(tokenIds.size) { i -> rebind(tokenIds[i]) }
    val list = TokenList(data.starts, tokenTypes, tokenIds.size, text)
    val children = Array<List<LightNode>>(typeIds.size) { i ->
        val indices: Array<Int>? = data.children[i]
        indices?.map(::LightNode) ?: emptyList()
    }
    val root = typeIds.lastIndex
    val tree = LightSyntaxTree(
        list, text, data.parents, data.tokenParents, root, rebind(typeIds[root]),
        Array(root) { index -> if (typeIds[index] == null) null else rebind(typeIds[index]) },
        children, data.to, data.from
    ) { it }
    val errors: Array<dynamic> = data.errors
    return ParsedKotlin(tree, errors.map { ParseError(it[0], it[1], it[2]) })
}
