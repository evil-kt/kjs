@file:OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class, org.jetbrains.kotlin.fir.extensions.FirExtensionApiInternals::class)
package kjs.frontend

import java.util.Properties
import org.jetbrains.kotlin.KtSourceElement
import org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar
import org.jetbrains.kotlin.config.CompilerConfiguration
import org.jetbrains.kotlin.diagnostics.DiagnosticReporter
import org.jetbrains.kotlin.diagnostics.reportOn
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.analysis.checkers.MppCheckerKind
import org.jetbrains.kotlin.fir.analysis.checkers.context.CheckerContext
import org.jetbrains.kotlin.fir.analysis.checkers.expression.ExpressionCheckers
import org.jetbrains.kotlin.fir.analysis.checkers.expression.FirExpressionChecker
import org.jetbrains.kotlin.fir.analysis.diagnostics.FirErrors
import org.jetbrains.kotlin.fir.analysis.extensions.FirAdditionalCheckersExtension
import org.jetbrains.kotlin.fir.expressions.FirExpression
import org.jetbrains.kotlin.fir.expressions.FirFunctionCall
import org.jetbrains.kotlin.fir.expressions.FirLiteralExpression
import org.jetbrains.kotlin.fir.expressions.FirNamedArgumentExpression
import org.jetbrains.kotlin.fir.extensions.*
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.references.builder.buildResolvedNamedReference
import org.jetbrains.kotlin.fir.resolve.calls.candidate.CallInfo
import org.jetbrains.kotlin.fir.symbols.impl.FirNamedFunctionSymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirRegularClassSymbol
import org.jetbrains.kotlin.name.Name

class Registrar : CompilerPluginRegistrar() {
    override val pluginId = "kjs.frontend"
    override val supportsK2 = true

    override fun ExtensionStorage.registerExtensions(configuration: CompilerConfiguration) {
        FirExtensionRegistrarAdapter.registerExtension(object : FirExtensionRegistrar() {
            override fun ExtensionRegistrarContext.configurePlugin() {
                +::Refiner
                +::Checkers
            }
        })
    }
}

// Read one immutable snapshot. No Node calls or project I/O inside resolution.
private val fields = Properties().apply {
    requireNotNull(Registrar::class.java.getResourceAsStream("/kjs.properties")).use { load(it) }
}
private val target = fields.getProperty("function")!!
private val allowed = fields.stringPropertyNames()
    .filter { it.startsWith("key.") }.map { it.removePrefix("key.") }.sorted()

private fun key(arg: FirExpression?): String? {
    val value = if (arg is FirNamedArgumentExpression) arg.expression else arg
    return (value as? FirLiteralExpression)?.value as? String
}

class Checkers(session: FirSession) : FirAdditionalCheckersExtension(session) {
    override val expressionCheckers = object : ExpressionCheckers() {
        override val functionCallCheckers = setOf(KeyChecker)
    }
}

object KeyChecker : FirExpressionChecker<FirFunctionCall>(MppCheckerKind.Common) {
    context(context: CheckerContext, reporter: DiagnosticReporter)
    override fun check(expression: FirFunctionCall) {
        val reference = expression.calleeReference as? FirResolvedNamedReference ?: return
        val symbol = reference.resolvedSymbol as? FirNamedFunctionSymbol ?: return
        if (symbol.callableId.asSingleFqName().asString() != target) return
        val arg = expression.argumentList.arguments.singleOrNull() ?: return
        val key = key(arg)
        if (key == null || !fields.containsKey("key." + key)) {
            reporter.reportOn(arg.source, FirErrors.UNSUPPORTED, "Expected a literal TypeScript key from " + allowed)
        }
    }
}

class Refiner(session: FirSession) : FirFunctionCallRefinementExtension(session) {
    override fun intercept(callInfo: CallInfo, symbol: FirNamedFunctionSymbol): CallReturnType? {
        if (symbol.callableId.asSingleFqName().asString() != target) return null
        val type = key(callInfo.arguments.singleOrNull())?.let { fields.getProperty("key." + it) }
        return CallReturnType(when (type) {
            "Double" -> session.builtinTypes.doubleType
            "String" -> session.builtinTypes.stringType
            "Boolean" -> session.builtinTypes.booleanType
            else -> session.builtinTypes.nullableAnyType
        })
    }

    // Keep the refined expression type but call the original JS import.
    override fun transform(call: FirFunctionCall, originalSymbol: FirNamedFunctionSymbol): FirFunctionCall {
        call.replaceCalleeReference(buildResolvedNamedReference {
            source = call.calleeReference.source
            name = call.calleeReference.name
            resolvedSymbol = originalSymbol
        })
        return call
    }

    override fun ownsSymbol(symbol: FirRegularClassSymbol) = false
    override fun anchorElement(symbol: FirRegularClassSymbol): KtSourceElement = error("No synthetic classes")
    override fun restoreSymbol(call: FirFunctionCall, name: Name): FirRegularClassSymbol? = null
}
