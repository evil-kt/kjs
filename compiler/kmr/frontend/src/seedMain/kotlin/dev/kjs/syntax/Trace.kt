package dev.kjs.syntax

import dev.evilkt.kmr.syntax.parseKotlin
import org.jetbrains.kotlin.kmp.tree.LightNode

/** Structural observation from the seed parser, used only by differential tests. */
fun syntaxTrace(text: String): String = buildString {
    val parsed = parseKotlin(text)
    val tree = parsed.tree
    fun visit(node: LightNode) {
        val children = tree.getChildren(node)
        append(node.index).append('|').append(tree.getType(node)).append('|')
        append(tree.getStartOffset(node)).append('|').append(tree.getEndOffset(node))
        append('|').append(children.size).append('\n')
        children.forEach(::visit)
    }
    visit(tree.getRoot())
    for (error in parsed.errors) {
        append('!').append(error.start).append('|').append(error.end).append('|').append(error.message).append('\n')
    }
}
