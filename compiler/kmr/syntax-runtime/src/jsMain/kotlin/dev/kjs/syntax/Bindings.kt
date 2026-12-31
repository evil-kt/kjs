@file:OptIn(ExperimentalJsExport::class)
package dev.kjs.syntax

import com.intellij.platform.syntax.*
import com.intellij.platform.syntax.element.SyntaxTokenTypes
import com.intellij.platform.syntax.lexer.*
import com.intellij.platform.syntax.parser.*
import com.intellij.platform.syntax.util.lexer.*

/** Adapt the generated scanner to the published syntax-api library. */
private class Scanner(val raw: dynamic) : FlexLexer {
    override fun yybegin(newState: Int) { raw.__syn_yybegin(newState) }
    override fun yystate(): Int = raw.__syn_yystate()
    override fun getTokenStart(): Int = raw.__syn_getTokenStart()
    override fun getTokenEnd(): Int = raw.__syn_getTokenEnd()
    override fun advance(): SyntaxElementType? = raw.__syn_advance()
    override fun reset(buffer: CharSequence, start: Int, end: Int, initialState: Int) {
        raw.__syn_reset(buffer.toString(), start, end, initialState)
    }
}

private fun tokens(input: dynamic): Set<SyntaxElementType> {
    val items: Array<SyntaxElementType> = js("Array.from(input)")
    return items.toSet()
}

@JsExport
fun flex(scanner: dynamic): dynamic = FlexAdapter(Scanner(scanner))

@JsExport
fun merging(target: dynamic, base: dynamic, types: dynamic): dynamic =
    object : MergingLexerAdapter(base as Lexer, tokens(types).asSyntaxElementTypeSet()) {
        override fun merge(tokenType: SyntaxElementType, lexer: Lexer): SyntaxElementType =
            target.__syn_merge(tokenType, lexer)
    }

private fun binder(raw: dynamic): WhitespacesAndCommentsBinder? = when {
    raw == null -> null
    raw is WhitespacesAndCommentsBinder -> raw
    else -> object : WhitespacesAndCommentsBinder {
        override fun getEdgePosition(
            tokens: List<SyntaxElementType>, atStreamEdge: Boolean,
            getter: WhitespacesAndCommentsBinder.TokenTextGetter
        ): Int = raw.__syn_getEdgePosition(tokens.toTypedArray(), atStreamEdge, getter)
    }
}

private fun unexpected(member: String): Nothing = error("Unknown syntax-api member $member")

/** Keep syntax-api instances inside this library. Callers retain opaque object identities. */
@JsExport
fun invokeSyntax(owner: String, raw: dynamic, key: String, args: Array<dynamic>): dynamic {
    val a: dynamic = args.getOrNull(0)
    val b: dynamic = args.getOrNull(1)
    return when (owner) {
        "syntax" -> when (key) {
            "SyntaxElementType" -> SyntaxElementType(a as String)
            else -> unexpected(key)
        }
        "SyntaxElementType" -> when (key) {
            "<get-index>" -> (raw as SyntaxElementType).index
            "toString" -> (raw as SyntaxElementType).toString()
            else -> unexpected(key)
        }
        "SyntaxTokenTypes" -> when (key) {
            "<get-ERROR_ELEMENT>" -> SyntaxTokenTypes.ERROR_ELEMENT
            "<get-WHITE_SPACE>" -> SyntaxTokenTypes.WHITE_SPACE
            "<get-BAD_CHARACTER>" -> SyntaxTokenTypes.BAD_CHARACTER
            else -> unexpected(key)
        }
        "lexer" -> when (key) {
            "performLexing" -> performLexing(a as String, b.__lexer as Lexer, cancellationProvider = null, logger = null)
            else -> unexpected(key)
        }
        "Lexer" -> with(raw as Lexer) {
            when (key) {
                "getTokenType" -> getTokenType()
                "getTokenText" -> getTokenText()
                "advance" -> advance()
                else -> unexpected(key)
            }
        }
        "SyntaxTreeBuilderFactory" -> SyntaxTreeBuilderFactory.builder(
            a as String, b as TokenList, tokens(args[2]), tokens(args[3])
        )
        "Builder" -> with(raw as SyntaxTreeBuilderFactory.Builder) {
            when (key) {
                "withStartOffset" -> withStartOffset(a as Int)
                "withWhitespaceOrCommentBindingPolicy" -> withWhitespaceOrCommentBindingPolicy(
                    object : WhitespaceOrCommentBindingPolicy {
                        override fun isLeftBound(elementType: SyntaxElementType): Boolean = a.__syn_isLeftBound(elementType)
                    }
                )
                "build" -> build()
                else -> unexpected(key)
            }
        }
        "SyntaxTreeBuilder", "SyntaxTreeBuilderAdapter" -> with(raw as SyntaxTreeBuilder) {
            when (key) {
                "<get-tokenType>" -> tokenType
                "<get-currentOffset>" -> currentOffset
                "<get-tokenText>" -> tokenText
                "<get-text>" -> text.toString()
                "<get-lastDoneMarker>" -> lastDoneMarker
                "<get-productions>" -> productions.toTypedArray()
                "<get-tokens>" -> this.tokens
                "mark" -> mark()
                "advanceLexer" -> advanceLexer()
                "lookAhead" -> lookAhead(a as Int)
                "rawLookup" -> rawLookup(a as Int)
                "rawTokenTypeStart" -> rawTokenTypeStart(a as Int)
                "rawTokenIndex" -> rawTokenIndex()
                "rawAdvanceLexer" -> rawAdvanceLexer(a as Int)
                "advanceToEOF" -> advanceToEOF()
                "eof" -> eof()
                "remapCurrentToken" -> remapCurrentToken(a as SyntaxElementType)
                "isWhitespaceOrComment" -> isWhitespaceOrComment(a as SyntaxElementType)
                "error" -> error(a as String)
                "setDebugMode" -> setDebugMode(a as Boolean)
                "setTokenTypeRemapper" -> setTokenTypeRemapper(a)
                "setWhitespaceSkippedCallback" -> setWhitespaceSkippedCallback(a)
                "enforceCommentTokens" -> enforceCommentTokens(tokens(a).asSyntaxElementTypeSet())
                "hasErrorsAfter" -> hasErrorsAfter(a)
                else -> unexpected(key)
            }
        }
        "Marker" -> with(raw as SyntaxTreeBuilder.Marker) {
            when (key) {
                "done" -> done(a as SyntaxElementType)
                "drop" -> drop()
                "precede" -> precede()
                "error" -> error(a as String)
                "rollbackTo" -> rollbackTo()
                "collapse" -> collapse(a as SyntaxElementType)
                "setCustomEdgeTokenBinders" -> setCustomEdgeTokenBinders(binder(a), binder(b))
                else -> unexpected(key)
            }
        }
        "Production" -> with(raw as SyntaxTreeBuilder.Production) {
            when (key) {
                "getNodeType" -> getNodeType()
                "getStartOffset" -> getStartOffset()
                "getEndOffset" -> getEndOffset()
                "getStartTokenIndex" -> getStartTokenIndex()
                "getEndTokenIndex" -> getEndTokenIndex()
                "getErrorMessage" -> getErrorMessage()
                "isErrorMarker" -> isErrorMarker()
                else -> unexpected(key)
            }
        }
        "TokenList" -> with(raw as TokenList) {
            when (key) {
                "<get-tokenCount>" -> tokenCount
                "getTokenStart" -> getTokenStart(a as Int)
                "getTokenEnd" -> getTokenEnd(a as Int)
                "getTokenType" -> getTokenType(a as Int)
                else -> unexpected(key)
            }
        }
        "parser" -> when (key) {
            "prepareProduction" -> prepareProduction(a as SyntaxTreeBuilder)
            else -> unexpected(key)
        }
        "ProductionResult" -> (raw as ProductionResult).productionMarkers
        "ProductionMarkerList" -> with(raw as ProductionMarkerList) {
            when (key) {
                "<get-size>" -> size
                "getMarker" -> getMarker(a as Int)
                "isDoneMarker" -> isDoneMarker(a as Int)
                else -> unexpected(key)
            }
        }
        "WhitespacesBinders" -> WhitespacesBinders.greedyRightBinder()
        "TokenTextGetter" -> {
            // The library may return a view supporting length and get only.
            val slice = (raw as WhitespacesAndCommentsBinder.TokenTextGetter).get(a as Int)
            buildString(slice.length) { for (i in slice.indices) append(slice[i]) }
        }
        else -> unexpected("$owner.$key")
    }
}
