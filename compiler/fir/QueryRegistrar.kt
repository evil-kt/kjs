@file:OptIn(
    org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class,
    org.jetbrains.kotlin.fir.extensions.FirExtensionApiInternals::class,
    org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.fir.expressions.UnresolvedExpressionTypeAccess::class,
)

package dev.kjs.query

import org.jetbrains.kotlin.KtSourceElement
import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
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
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.expressions.impl.FirResolvedArgumentList
import org.jetbrains.kotlin.fir.declarations.builder.buildValueParameterCopy
import org.jetbrains.kotlin.fir.declarations.getAnnotationByClassId
import org.jetbrains.kotlin.fir.declarations.getStringArgument
import org.jetbrains.kotlin.fir.extensions.*
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.references.FirNamedReference
import org.jetbrains.kotlin.fir.references.builder.buildResolvedNamedReference
import org.jetbrains.kotlin.fir.resolve.calls.candidate.CallInfo
import org.jetbrains.kotlin.fir.symbols.impl.FirNamedFunctionSymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirRegularClassSymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirValueParameterSymbol
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.types.builder.buildResolvedTypeRef
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.name.Name

class QueryCliRegistrar : CompilerPluginRegistrar() {
    override val pluginId = "dev.kjs.query"
    override val supportsK2 = true
    override fun ExtensionStorage.registerExtensions(configuration: CompilerConfiguration) {
        FirExtensionRegistrarAdapter.registerExtension(QueryRegistrar())
        System.getenv("KJS_KLIB_INDEX")?.let {
            IrGenerationExtension.registerExtension(KlibIndex(java.io.File(it)))
        }
        System.getenv("KJS_PUBLIC_INDEX")?.let {
            IrGenerationExtension.registerExtension(KlibIndex(java.io.File(it), onlyExports = true))
        }
        IrGenerationExtension.registerExtension(LowerJsMembers())
        System.getProperty("kjs.componentIndex")?.let {
            IrGenerationExtension.registerExtension(ComponentIndex(java.io.File(it)))
        }
    }
}

open class QueryRegistrar : FirExtensionRegistrar() {
    internal open fun client(session: FirSession): Inference? = Inference.cli

    override fun ExtensionRegistrarContext.configurePlugin() {
        +{ session: FirSession -> FirTsTypes(session, this@QueryRegistrar) }
        +{ session: FirSession -> JsTypeAttributes(session, this@QueryRegistrar) }
        +{ session: FirSession -> CallRefiner(session, this@QueryRegistrar) }
        +{ session: FirSession -> CallChecks(session, this@QueryRegistrar) }
        +{ session: FirSession -> WriteType(session, this@QueryRegistrar) }
    }
}

private val signatureId = ClassId.topLevel(FqName("dev.kjs.JsSignature"))
internal val inferId = ClassId.topLevel(FqName("dev.kjs.jsinfer"))

private fun FirNamedFunctionSymbol.binding(session: FirSession, registrar: QueryRegistrar): Binding? {
    val pkg = callableId.packageName.asString()
    // Projection operators already have a concrete call signature. They
    // are JS invocation / indexing, never a method named "invoke" or "get".
    val memberOf = rowKeyOrNull()
    if (memberOf != null && fir.status.isOperator) return null
    val owner = callableId.classId
    // Resolve the annotation on the declaration, never the spelling at the use
    // site. In particular, local import aliases must keep the same contract.
    if (owner == null && fir.annotations.isNotEmpty() && (fir.returnTypeRef as? FirResolvedTypeRef)?.coneType?.classId == inferId) {
        val annotation = resolvedAnnotationsWithArguments.getAnnotationByClassId(signatureId, session)
        if (annotation != null) return Binding(name.asString(), with(session) {
            annotation.getStringArgument(Name.identifier("value")).orEmpty()
        }, callableId.asSingleFqName().asString())
    }
    val target = when {
        memberOf != null -> memberOf + "." + name.asString()
        owner != null -> return null
        pkg == "dev.kjs.tables" -> name.asString()
        pkg.startsWith("dev.kjs.npm.") -> pkg.removePrefix("dev.kjs.npm.") + "." + name.asString()
        fir.status.isExternal && (pkg.startsWith("local.") || pkg.startsWith("npm.") || pkg.startsWith("node.")) ->
            return registrar.client(session)?.importedBinding(pkg, name.asString())
        else -> return null
    }
    return Binding(target)
}

private fun KtSourceElement?.site(path: String? = null) = CallSite(path.orEmpty(), this?.startOffset ?: -1, this?.endOffset ?: -1)

private fun FirNamedFunctionSymbol.indexOwner(): String? {
    if (!fir.status.isOperator || name.asString() !in setOf("get","set")) return null
    return rowKeyOrNull()
}

private fun List<FirExpression>.indexKey() = (firstOrNull() as? FirLiteralExpression)?.value as? String

// K2 normally uses the property type for both directions. Change only this
// assignment's LHS after resolving the original symbol, never the declaration.
private class WriteType(session: FirSession, private val registrar: QueryRegistrar) : FirAssignExpressionAltererExtension(session) {
    private val mapping by lazy { session.tsTypes() }
    override fun transformVariableAssignment(variableAssignment: FirVariableAssignment): FirStatement? {
        val left = variableAssignment.lValue
        if (left.propertySymbol()?.rowKeyOrNull() == null) return null
        val registry = registrar.client(session)?.projection ?: return null
        val field = registry.member(left) ?: return null
        val setter = field.parts.getOrNull(1) ?: return null
        left.replaceConeTypeOrNull(if (setter.kind == "union") ConeDynamicType.create(session) else mapping.type(setter, registry))
        return null
    }
}

private class CallChecks(session: FirSession, registrar: QueryRegistrar) : FirAdditionalCheckersExtension(session) {
    override val expressionCheckers = object : ExpressionCheckers() {
        override val qualifiedAccessExpressionCheckers = setOf(object : FirExpressionChecker<FirQualifiedAccessExpression>(MppCheckerKind.Common) {
            context(context: CheckerContext, reporter: DiagnosticReporter)
            override fun check(expression: FirQualifiedAccessExpression) {
                val id = expression.explicitReceiver?.coneTypeOrNull?.viewKey() ?: return
                val name = (expression.calleeReference as? FirNamedReference)?.name?.asString()
                val message = registrar.client(session)?.projection?.failure(id, name) ?: return
                reporter.reportOn(expression.calleeReference.source ?: expression.source,
                    FirErrors.UNSUPPORTED, "Cannot expand TS member: $message")
            }
        })
        override val variableAssignmentCheckers = setOf(object : FirExpressionChecker<FirVariableAssignment>(MppCheckerKind.Common) {
            context(context: CheckerContext, reporter: DiagnosticReporter)
            override fun check(expression: FirVariableAssignment) {
                val rhs = expression.rValue
                if (expression.lValue.propertySymbol()?.rowKeyOrNull() == null) return
                val client = registrar.client(session) ?: return
                val property = client.projection.member(expression.lValue) ?: return
                if (!property.writable) return
                val write = property.writeType(client.exactOptional)
                if (write.kind in setOf("dynamic", "unknown")) return
                if (write.kind == "union" || rhs.coneTypeOrNull?.isMarkedNullable == true || rhs.isUndefined()) {
                    val message = client.checkWrite(rhs, write, session)
                    if (message != null) reporter.reportOn(rhs.source, FirErrors.UNSUPPORTED, message)
                }
            }
        })
        override val functionCallCheckers = setOf(object : FirExpressionChecker<FirFunctionCall>(MppCheckerKind.Common) {
            context(context: CheckerContext, reporter: DiagnosticReporter)
            override fun check(expression: FirFunctionCall) {
                val ref = expression.calleeReference as? FirResolvedNamedReference ?: return
                val symbol = ref.resolvedSymbol as? FirNamedFunctionSymbol ?: return
                if (symbol.name.asString()=="invoke" && symbol.rowKeyOrNull()!=null &&
                    symbol.fir.status.isOperator) {
                    val client = registrar.client(session) ?: return
                    val id = symbol.rowKeyOrNull() ?: return
                    val method = client.projection.member(id,"invoke") ?: return
                    val args = expression.argumentList.arguments
                    for (guard in method.parts.drop(1)) {
                        val item = args.getOrNull(guard.text.toInt()) ?: continue
                        val values = (item as? FirVarargArgumentsExpression)?.arguments ?: listOf(item)
                        for (v in values) {
                            val error = client.checkWrite(v,guard.only,session) ?: continue
                            reporter.reportOn(v.source,FirErrors.UNSUPPORTED,error.replace("TS2322 Cannot assign","TS2345 Cannot pass"))
                        }
                    }
                    return
                }
                val owner = symbol.indexOwner()
                if (owner != null) {
                    val args = expression.argumentList.arguments
                    val client = registrar.client(session) ?: return
                    val key = args.indexKey() ?: return
                    val field = client.projection.indexedField(owner,key) ?: return
                    val failure = client.projection.failure(owner,key)
                    if (failure != null) reporter.reportOn(args.first().source,FirErrors.UNSUPPORTED,failure)
                    else if (args.size == 2) {
                        val expected = field.writeType(client.exactOptional)
                        val problem = when {
                            !field.writable -> "TS2540 Cannot assign to readonly property '$key'"
                            expected.kind in setOf("dynamic","unknown") -> null
                            else -> client.checkWrite(args[1],expected,session)
                        }
                        if (problem != null) reporter.reportOn(args[1].source,FirErrors.UNSUPPORTED,problem)
                    }
                    return
                }
                val binding = symbol.binding(session, registrar) ?: return
                val args = binding.arguments(expression.argumentList.arguments)
                // K2 already reports an invalid lambda body at the bad member.
                // An error type is not a second TS argument error.
                if (args.any { it.coneTypeOrNull?.hasError() == true }) return
                val response = registrar.client(session)?.resolve(binding, args,
                    site = expression.source.site(context.containingFile?.path), typeArguments = expression.typeArguments, session=session) ?: return
                when (response) {
                    is Outcome.Invalid -> {
                        val where = diagnosticArgument(args, response.path) ?: expression
                        reporter.reportOn(where.source, FirErrors.UNSUPPORTED, response.message)
                    }
                    is Outcome.Failure -> reporter.reportOn(expression.source, FirErrors.UNSUPPORTED, response.message)
                    else -> Unit
                }
            }
        })
    }
}

private class CallRefiner(session: FirSession, private val registrar: QueryRegistrar) : FirFunctionCallRefinementExtension(session) {
    private val mapping by lazy { session.tsTypes() }

    // Use the same union rules for heterogeneous rows and the TS evaluator.
    // Preserve explicit type arguments and all non-projection array calls.
    private fun recordArray(callInfo: CallInfo): CallReturnType? {
        if (callInfo.arguments.size < 2 || callInfo.typeArguments.isNotEmpty()) return null
        val elements = callInfo.arguments.map {
            val type = it.coneTypeOrNull ?: return null
            if (type.viewKey() == null || type.isMarkedNullable) return null
            typed(type)
        }.distinct()
        if (elements.size < 2) return null
        val registry = registrar.client(session)?.projection ?: return null
        val row = try { registry.project(union(elements)) } catch (_: NoRule) { return null }
        val result = mapping.type(unary("array", row), registry)
        return CallReturnType(buildResolvedTypeRef { coneType = result })
    }

    private fun returnType(type: TsType, args: List<FirExpression>, registry: TypeProjection): ConeKotlinType? =
        if (type.kind == "input") args.getOrNull(type.text.toInt())?.coneTypeOrNull else mapping.type(type, registry)

    override fun intercept(callInfo: CallInfo, symbol: FirNamedFunctionSymbol): CallReturnType? {
        if (symbol.name.asString() == "arrayOf" && symbol.callableId.asSingleFqName().asString() == "kotlin.arrayOf") {
            return recordArray(callInfo)
        }
        if (symbol.name.asString() == "get") {
            val owner = symbol.indexOwner()
            if (owner != null) {
                // A refinement can make K2 accept an otherwise inapplicable
                // operator candidate. Leave invalid keys to normal resolution.
                val key = callInfo.arguments.singleOrNull() ?: return null
                val type = key.coneTypeOrNull
                if (type != null && type !is ConeDynamicType &&
                    (type.isMarkedNullable || type.classId?.asSingleFqName()?.asString() != "kotlin.String")) return null
                val registry = registrar.client(session)?.projection ?: return null
                val op = registry.member(owner,"get")?.takeIf { it.kind=="operator" } ?: return null
                val known = registry.indexedField(owner,callInfo.arguments.indexKey())
                val result = mapping.type(known?.readType() ?: op.only.parts.last(),registry)
                return CallReturnType(buildResolvedTypeRef { coneType = result })
            }
        }
        // Library FIR sessions in IDEA may retain the binary annotation
        // without running the source module's attribute extension.
        mapping.restore(symbol.fir.returnTypeRef)?.let { restored ->
            return CallReturnType(buildResolvedTypeRef { coneType = restored })
        }
        val binding = symbol.binding(session, registrar) ?: return null
        val client = registrar.client(session) ?: return null
        val args = binding.arguments(callInfo.arguments)
        val response = client.resolve(binding, args, contextual = true,
            site = callInfo.callSite.source.site(callInfo.containingFile.sourceFile?.path),
            typeArguments = callInfo.typeArguments, session=session) as? Outcome.Resolved ?: return null
        if (response.type.kind == "context") return contextualize(symbol, response.type, client.projection)
        val result = returnType(response.type, args, client.projection) ?: return null
        return CallReturnType(buildResolvedTypeRef { coneType = result })
    }

    // Only the candidate owns these specialized parameters. Mutating the
    // original declaration would leak this call's selection into later calls.
    private fun contextualize(symbol: FirNamedFunctionSymbol, context: TsType, registry: TypeProjection): CallReturnType? {
        val types = mutableMapOf<Int, ConeKotlinType>()
        val results = mutableMapOf<Int, ConeKotlinType>()
        for (callback in context.parts) {
            val index = callback.text.toInt()
            val inputs = callback.parts.map { t ->
                val inner = if (t.kind == "nullable") t.only else t
                if (inner.kind != "callbackResult") mapping.type(t,registry) else {
                    val value = results[inner.text.toInt()] ?: return null
                    if (t.kind != "nullable") value else value.nullableView(t.text,session)
                }
            }
            val formal = symbol.valueParameterSymbols.getOrNull(index)?.resolvedReturnType ?: return null
            if (formal is ConeDynamicType && inputs.isEmpty()) continue
            val fn = ClassId.topLevel(FqName("kotlin.Function" + inputs.size))
            val result = when (formal) {
                is ConeTypeParameterType -> formal
                is ConeDynamicType -> session.builtinTypes.nullableAnyType.coneType
                else -> formal.typeArguments.lastOrNull() as? ConeKotlinType ?: return null
            }
            results[index] = result
            types[index] = fn.constructClassLikeType((inputs + result).toTypedArray(), false)
        }
        return CallReturnType(symbol.resolvedReturnTypeRef) { candidate ->
            val function = candidate.fir
            function.replaceValueParameters(function.valueParameters.mapIndexed { i, p ->
                val type = types[i] ?: return@mapIndexed p
                buildValueParameterCopy(p) {
                    this.symbol = FirValueParameterSymbol()
                    containingDeclarationSymbol = candidate
                    returnTypeRef = buildResolvedTypeRef { coneType = type }
                }
            })
        }
    }

    // Keep the inferred expression type but dispatch directly to the JS export.
    override fun transform(call: FirFunctionCall, originalSymbol: FirNamedFunctionSymbol): FirFunctionCall {
        val args = call.argumentList.arguments
        val binding = if (args.any { it is FirAnonymousFunctionExpression }) originalSymbol.binding(session, registrar) else null
        if (binding != null) {
            // K2 has now inferred R. Submit the actual function type to TS,
            // then restore parameter identity before the FIR-to-IR conversion.
            val parameters = originalSymbol.fir.valueParameters.associateBy { it.name }
            (call.argumentList as? FirResolvedArgumentList)?.mapping?.replaceAll { _, p -> parameters.getValue(p.name) }
            val client = registrar.client(session)
            val final = client?.resolve(binding, args, site = call.source.site(),
                typeArguments = call.typeArguments, session=session)
            if (final is Outcome.Resolved) {
                returnType(final.type, args, client.projection)?.let { call.replaceConeTypeOrNull(it) }
            }
        }
        call.replaceCalleeReference(buildResolvedNamedReference {
            source = call.calleeReference.source
            name = call.calleeReference.name
            resolvedSymbol = originalSymbol
        })
        return call
    }

    override fun ownsSymbol(symbol: FirRegularClassSymbol) = false
    override fun anchorElement(symbol: FirRegularClassSymbol): KtSourceElement = error("No local classes")
    override fun restoreSymbol(call: FirFunctionCall, name: Name): FirRegularClassSymbol? = null
}
