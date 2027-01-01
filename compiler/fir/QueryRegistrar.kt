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
import org.jetbrains.kotlin.config.messageCollector
import org.jetbrains.kotlin.diagnostics.DiagnosticReporter
import org.jetbrains.kotlin.diagnostics.reportOn
import org.jetbrains.kotlin.fir.FirSession
import org.jetbrains.kotlin.fir.analysis.checkers.MppCheckerKind
import org.jetbrains.kotlin.fir.analysis.checkers.type.FirTypeChecker
import org.jetbrains.kotlin.fir.analysis.checkers.type.TypeCheckers
import org.jetbrains.kotlin.fir.analysis.checkers.context.CheckerContext
import org.jetbrains.kotlin.fir.analysis.checkers.expression.ExpressionCheckers
import org.jetbrains.kotlin.fir.analysis.checkers.expression.FirExpressionChecker
import org.jetbrains.kotlin.fir.analysis.diagnostics.FirErrors
import org.jetbrains.kotlin.fir.analysis.extensions.FirAdditionalCheckersExtension
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.expressions.impl.FirResolvedArgumentList
import org.jetbrains.kotlin.fir.declarations.builder.buildValueParameterCopy
import org.jetbrains.kotlin.fir.declarations.getAnnotationByClassId
import org.jetbrains.kotlin.fir.declarations.getBooleanArgument
import org.jetbrains.kotlin.fir.declarations.getKClassArgument
import org.jetbrains.kotlin.fir.declarations.getStringArgument
import org.jetbrains.kotlin.fir.extensions.*
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.references.FirResolvedErrorReference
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
    @OptIn(org.jetbrains.kotlin.config.MessageCollectorAccess::class)
    override fun ExtensionStorage.registerExtensions(configuration: CompilerConfiguration) {
        FirExtensionRegistrarAdapter.registerExtension(QueryRegistrar())
        IrGenerationExtension.registerExtension(PublicInterop(configuration.messageCollector))
        IrGenerationExtension.registerExtension(NativeProperties())
        IrGenerationExtension.registerExtension(LowerJsMembers())
        IrGenerationExtension.registerExtension(EraseViews())
        System.getenv("KJS_KLIB_INDEX")?.let {
            IrGenerationExtension.registerExtension(KlibIndex(java.io.File(it)))
        }
        System.getenv("KJS_PUBLIC_INDEX")?.let {
            IrGenerationExtension.registerExtension(KlibIndex(java.io.File(it), onlyExports = true))
        }
        System.getProperty("kjs.componentIndex")?.let {
            IrGenerationExtension.registerExtension(ComponentIndex(java.io.File(it)))
        }
    }
}

open class QueryRegistrar() : FirExtensionRegistrar() {
    // In a normal IDE installation FIR also creates sessions for unrelated
    // projects. Only a kjs module may receive JS checks and call refinements.
    internal open fun enabled(session: FirSession): Boolean = true
    internal open fun client(session: FirSession): Inference? = Inference.cli

    override fun ExtensionRegistrarContext.configurePlugin() {
        +{ session: FirSession -> FirTsTypes(session, this@QueryRegistrar) }
        +{ session: FirSession -> JsTypeAttributes(session, this@QueryRegistrar) }
        +{ session: FirSession -> CallRefiner(session, this@QueryRegistrar) }
        +{ session: FirSession ->
            if (this@QueryRegistrar.enabled(session)) CallChecks(session, this@QueryRegistrar)
            else object: FirAdditionalCheckersExtension(session) {}
        }
        +{ session: FirSession -> WriteType(session, this@QueryRegistrar) }
        +{ session:FirSession -> ImportViews(session, this@QueryRegistrar.enabled(session)) }
        +{ session:FirSession -> EditorDeclarations(session,this@QueryRegistrar) }
        +{ session:FirSession -> DslDeclarations(session,this@QueryRegistrar) }
        +{ session:FirSession -> EditorSupertypes(session,this@QueryRegistrar) }
    }
}

private val signatureId = ClassId.topLevel(FqName("dev.kjs.JsSignature"))
private val projectionId = ClassId.topLevel(FqName("dev.kjs.JsProjection"))

// A concrete Kotlin carrier already owns substitution and delegate access.
// Require the very same type parameter, not just equal parameter names.
private fun FirNamedFunctionSymbol.forwardedCarrier(result: ConeKotlinType?, session: FirSession): TsType? {
    val parameter = valueParameterSymbols.singleOrNull()?.resolvedReturnType as? ConeTypeParameterType ?: return null
    if (parameter.isMarkedNullable || result == null || result.isMarkedNullable ||
        result.typeArguments.singleOrNull()?.type != parameter) return null
    val carrier = result.nativeType(session)?.takeIf { it.property.isNotEmpty() } ?: return null
    return carrier.application(listOf(TsType("input","0")))
}

private fun FirNamedFunctionSymbol.resultCarrier(binding: Binding, session: FirSession): NativeResult? {
    if (binding.signature?.trimStart()?.startsWith("typeof ") != true ||
        (resolvedReturnType !is ConeDynamicType && resolvedReturnType.classId != inferId)) return null
    val marker = resolvedAnnotationsWithArguments.getAnnotationByClassId(signatureId, session) ?: return null
    val type = with(session) { marker.getKClassArgument(Name.identifier("resultType")) } ?: return null
    val carrier = type.nativeType(session)?.takeIf { it.property.isNotEmpty() } ?: return null
    val readonly = with(session) { marker.getBooleanArgument(Name.identifier("readonlyKeys")) } == true
    return NativeResult(carrier, readonly)
}

// Provenance is per expression, never per structural row. Two classes can
// project to the same fields without having the same original Kotlin type.
private data class ProjectionSource(val family: String, val original: ConeKotlinType) :
    ConeAttribute<ProjectionSource>() {
    override val key get() = ProjectionSource::class
    override val keepInInferredDeclarationType get() = true
    override val implementsEquality get() = true
    override fun union(other: ProjectionSource?) = takeIf { it == other }
    override fun intersect(other: ProjectionSource?) = takeIf { other == null || it == other }
    override fun add(other: ProjectionSource?) = other ?: this
    override fun isSubtypeOf(other: ProjectionSource?) = true
}
internal val inferId = ClassId.topLevel(FqName("dev.kjs.jsinfer"))

private fun FirNamedFunctionSymbol.operation(): String? =
    ((fir.origin as? org.jetbrains.kotlin.fir.declarations.FirDeclarationOrigin.Plugin)?.key as? MemberKey)
        ?.action?.takeIf { it.isNotEmpty() }

private fun FirNamedFunctionSymbol.binding(session: FirSession, registrar: QueryRegistrar,
    receiver:ConeKotlinType?=null): Binding? {
    val pkg = callableId.packageName.asString()
    // Projection operators already have a concrete call signature. They
    // are JS invocation / indexing, never a method named "invoke" or "get".
    val editor=callableId.classId?.editorRow()
    val memberOf = if (editor!=null) {
        val registry=registrar.client(session)?.projection ?: return null
        receiver?.editorKey(registry,session) ?: rowKeyOrNull()
    } else rowKeyOrNull()
    if (memberOf != null && fir.status.isOperator && operation() == null) return null
    val owner = callableId.classId
    // Resolve the annotation on the declaration, never the spelling at the use
    // site. In particular, local import aliases must keep the same contract.
    val result = (fir.returnTypeRef as? FirResolvedTypeRef)?.coneType
    // In an IDE, forcing the arguments of an unrelated DSL annotation from
    // IMPLICIT_TYPES_BODY_RESOLVE can recursively enter constant evaluation.
    if (fir.annotations.getAnnotationByClassId(signatureId,session)!=null) {
        val annotation = resolvedAnnotationsWithArguments.getAnnotationByClassId(signatureId, session)
        if (annotation != null) {
            val contract = with(session) { annotation.getStringArgument(Name.identifier("value")).orEmpty() }
            // Only an explicit external reference opts a concrete Kotlin result in.
            // Older inline call signatures still refine dynamic / jsinfer only.
            if (result is ConeDynamicType || result?.classId == inferId || contract.trimStart().startsWith("typeof "))
                return Binding(name.asString(), contract, callableId.asSingleFqName().asString(),
                    dynamicResult = result is ConeDynamicType, declaredCarrier = forwardedCarrier(result, session))
        }
    }
    val target = when {
        memberOf != null -> memberOf + "." + name.asString()
        owner != null -> return null
        pkg == "dev.kjs.tables" -> name.asString()
        pkg == "dev.kjs.globals" && fir.status.isExternal -> "__kjs_global_"+name.asString()
        pkg.startsWith("dev.kjs.npm.") -> pkg.removePrefix("dev.kjs.npm.") + "." + name.asString()
        fir.status.isExternal && (pkg.startsWith("local.") || pkg.startsWith("npm.") || pkg.startsWith("node.")) ->
            return registrar.client(session)?.importedBinding(pkg, name.asString())
        else -> return null
    }
    return Binding(target)
}

private fun KtSourceElement?.site(path: String? = null) = CallSite(path.orEmpty(), this?.startOffset ?: -1, this?.endOffset ?: -1)

private fun FirNamedFunctionSymbol.promiseMethod(): Boolean {
    val owner = callableId.classId
    if (owner!=promiseId && owner!=thenableId) return false
    return when (name.asString()) {
        "then","catch","finally" -> true
        else -> false
    }
}

private fun FirNamedFunctionSymbol.hostBinding() =
    ((fir.origin as? org.jetbrains.kotlin.fir.declarations.FirDeclarationOrigin.Plugin)?.key as? InvokeKey)?.binding

private tailrec fun FirExpression.unwrappedCallback(): FirExpression =
    if (this is FirWrappedArgumentExpression) expression.unwrappedCallback() else this

private fun FirFunctionCall.hostCallbacks(host: KotlinBinding, visit:(FirExpression,JsCallbackPolicy)->Unit) {
    val args = argumentList as? FirResolvedArgumentList ?: return
    for ((arg,parameter) in args.mapping) {
        val policy = host.callbacks[parameter.name.asString()] ?: continue
        visit(arg.unwrappedCallback(),policy)
    }
}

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
        if (left.propertySymbol()==null) return null
        val registry = registrar.client(session)?.projection ?: return null
        val field = registry.member(left,session) ?: return null
        val setter = field.writeType(registry.plan.exactOptional)
        when {
            // Match an external interface structurally at this assignment only.
            // The paired assignment checker verifies every such RHS, including non-null ones.
            setter.kind=="union" || setter.structuralWrite(registry) ->
                left.replaceConeTypeOrNull(ConeDynamicType.create(session))
            field.parts.size>1 -> left.replaceConeTypeOrNull(mapping.type(setter,registry))
        }
        return null
    }
}

// A checker-owned record carries a non-empty identity. TypeOperations
// deliberately cannot compare it as a local structure. Keep the K2 property
// type in that case, including its source range and nested mismatch details.
private fun TsType.structuralWrite(registry:TypeProjection) =
    kind=="shape" && !registry.named.knows(text) && registry.invocation(text)==null &&
        registry.rows[text]?.text == ""

private class CallChecks(session: FirSession, registrar: QueryRegistrar) : FirAdditionalCheckersExtension(session) {
    override val declarationCheckers = NativeNameChecks
    override val typeCheckers = object : TypeCheckers() {
        override val resolvedTypeRefCheckers = setOf(object : FirTypeChecker<FirResolvedTypeRef>(MppCheckerKind.Common) {
            context(context: CheckerContext, reporter: DiagnosticReporter)
            override fun check(typeRef: FirResolvedTypeRef) {
                val type = typeRef.coneType
                val editor=type.classId?.editorRow()
                if (type.classId != inferId && editor==null) return
                val args = (type.abbreviatedType?.typeArguments ?: type.typeArguments).takeIf { it.isNotEmpty() } ?: return
                val registry = registrar.client(session)?.projection ?: return
                val key = editor ?: registry.named.base(type.attributes[TsView::class]?.id ?: type.viewKey() ?: return)
                if (!registry.named.generic(key)) return
                val violation = try {
                    registry.named.violation(key,args.map { arg ->
                        arg.type?.let { try { registry.argumentType(typed(it,session)) } catch (_: IllegalArgumentException) { null } }
                    })
                } catch (_: NoRule) { null }
                if (violation!=null) reporter.reportOn(typeRef.source,FirErrors.UNSUPPORTED,violation)
            }
        })
    }
    override val expressionCheckers = object : ExpressionCheckers() {
        override val returnExpressionCheckers = setOf(
            object : FirExpressionChecker<FirReturnExpression>(MppCheckerKind.Common) {
                context(context: CheckerContext, reporter: DiagnosticReporter)
                override fun check(expression: FirReturnExpression) {
                    val target = expression.target.labeledElement.returnTypeRef as? FirResolvedTypeRef ?: return
                    checkResize(target.coneType, expression.result, reporter, context)
                }
            })
        override val qualifiedAccessExpressionCheckers = setOf(object : FirExpressionChecker<FirQualifiedAccessExpression>(MppCheckerKind.Common) {
            context(context: CheckerContext, reporter: DiagnosticReporter)
            override fun check(expression: FirQualifiedAccessExpression) {
                // K2 already rejects an inapplicable extension (e.g. a Book
                // field before awaiting Promise<Book>). Do not diagnose it twice.
                if (expression.calleeReference is FirResolvedErrorReference) return
                val type = expression.explicitReceiver?.coneTypeOrNull ?: return
                // Matching a JS contract permits an assignment. It does not
                // grant an absent optional JS field to the Kotlin class.
                val property = expression.propertySymbol()
                if (property!=null && property.callableId?.classId==null && property.rowKeyOrNull()!=null &&
                    type is ConeClassLikeType && type.classId?.editorRow()==null && type.viewKey()==null) {
                    reporter.reportOn(expression.calleeReference.source ?: expression.source,FirErrors.UNSUPPORTED,
                        "TS2339 Access '${property.name}' through its declared JS type")
                    return
                }
                val id = type.viewKey() ?: return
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
                checkResize(expression.lValue.coneTypeOrNull, rhs, reporter, context)
                if (expression.lValue.propertySymbol()==null) return
                val client = registrar.client(session) ?: return
                val property = client.projection.member(expression.lValue,session) ?: return
                if (!property.writable) return
                val write = property.writeType(client.exactOptional)
                if (write.kind in setOf("dynamic", "unknown")) return
                if (write.kind == "union" || write.structuralWrite(client.projection) ||
                    rhs.coneTypeOrNull?.isMarkedNullable == true || rhs.isUndefined()) {
                    val message = client.checkWrite(rhs, write, session)
                    if (message != null) reporter.reportOn(rhs.source, FirErrors.UNSUPPORTED, message.atJsSource(expression.source,true))
                }
            }
        })
        override val functionCallCheckers = setOf(object : FirExpressionChecker<FirFunctionCall>(MppCheckerKind.Common) {
            context(context: CheckerContext, reporter: DiagnosticReporter)
            override fun check(expression: FirFunctionCall) {
                val ref = expression.calleeReference as? FirResolvedNamedReference ?: return
                for ((arg,parameter) in (expression.argumentList as? FirResolvedArgumentList)?.mapping.orEmpty()) {
                    val target = (parameter.returnTypeRef as? FirResolvedTypeRef)?.coneType ?: continue
                    if (target.classId==arrayId) checkResize(target, arg, reporter, context)
                }
                val symbol = ref.resolvedSymbol as? FirNamedFunctionSymbol ?: return
                // A binary parameter has already been erased to @JsView jsinfer.
                // Recheck its structural and private-brand contract in the consumer.
                if (!symbol.fir.origin.fromSource) {
                    val mapping=(expression.argumentList as? FirResolvedArgumentList)?.mapping.orEmpty()
                    for((arg,p) in mapping) {
                        val target=(p.returnTypeRef as? FirResolvedTypeRef)?.coneType ?: continue
                        if(target.classId!=inferId) continue
                        val registry=registrar.client(session)?.projection ?: continue
                        val expected=target.effectiveView(registry,session) ?: continue
                        val value=arg.coneTypeOrNull?.effectiveView(registry,session) ?: continue
                        if (!value.isSubtypeOf(expected))
                            reporter.reportOn(arg.source,FirErrors.UNSUPPORTED,"Type mismatch: expected $expected, actual $value")
                    }
                }
                val host = symbol.hostBinding()
                if (host != null) {
                    if (host.target == null) reporter.reportOn(expression.source, FirErrors.UNSUPPORTED,
                        "Missing kjs plugin for " + host.operation)
                    host.checkScalars(expression,context,registrar.client(session)) { arg,issue -> reporter.reportOn(arg.source,FirErrors.UNSUPPORTED,issue) }
                    if (host.generics.isNotEmpty()) {
                        val registry=registrar.client(session)?.projection ?: return
                        host.checkArguments(expression,session,registry) { arg,issue ->
                            reporter.reportOn(arg.source,FirErrors.UNSUPPORTED,issue)
                        }
                    }
                    if (host.callbacks.isEmpty()) return
                    val client = registrar.client(session) ?: return
                    expression.hostCallbacks(host) { arg,policy ->
                        val error = client.checkWrite(arg,client.projection.project(policy.type),session)
                        if (error!=null) reporter.reportOn(arg.source,FirErrors.UNSUPPORTED,
                            error.replace("TS2322 Cannot assign","TS2345 Cannot pass"))
                        else if (policy.handlesRejection!=true && arg.returnsPromise())
                            reporter.reportOn(arg.source,AsyncDiagnostics.ignoredPromise)
                    }
                    return
                }
                if (symbol.name.asString()=="invoke" && symbol.rowKeyOrNull()!=null &&
                    symbol.fir.status.isOperator && symbol.operation() == null) {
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
                val binding = symbol.binding(session, registrar,expression.dispatchReceiver?.coneTypeOrNull) ?: return
                val args = binding.arguments(expression.argumentList.arguments)
                // K2 already reports an invalid lambda body at the bad member.
                // An error type is not a second TS argument error.
                if (args.any { it.coneTypeOrNull?.hasError() == true }) return
                val client = registrar.client(session) ?: return
                val response = client.resolve(binding, args,
                    carrier = symbol.resultCarrier(binding, session),
                    site = expression.source.site(context.containingFile?.path), typeArguments = expression.typeArguments, session=session)
                when (response) {
                    is Outcome.Invalid -> {
                        val where = diagnosticArgument(args, response.path) ?: expression
                        val message = if (binding.signature == null) response.message else
                            response.message.replace("__signature",symbol.name.asString())
                        reporter.reportOn(where.source, FirErrors.UNSUPPORTED, message.atJsSource(where.source))
                    }
                    is Outcome.Failure -> reporter.reportOn(expression.source, FirErrors.UNSUPPORTED, response.message)
                    is Outcome.Resolved -> for ((i, arg) in args.withIndex()) {
                        if (arg.returnsPromise() && client.ignoresCallbackResult(binding,i))
                            reporter.reportOn(arg.source,AsyncDiagnostics.ignoredPromise)
                    }
                    else -> Unit
                }
            }
        })
    }
}

private fun FirExpression.hasNestedCallback(): Boolean {
    val value=(this as? FirWrappedArgumentExpression)?.expression ?: this
    if(value is FirVarargArgumentsExpression) return value.arguments.any { it.hasNestedCallback() }
    return value.pairElements()?.lastOrNull()?.let {
        it is FirAnonymousFunctionExpression || it is FirCallableReferenceAccess
    } == true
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

    private val enabled=registrar.enabled(session)
    override fun intercept(callInfo: CallInfo, symbol: FirNamedFunctionSymbol): CallReturnType? {
        if (!enabled) return null
        // An inherited fluent method returns the same object. Do not replace its
        // overloads, parameter names, generic constraints or implementation.
        val owner = symbol.callableId.classId
        if (owner!=null && callInfo.explicitReceiver!=null) {
            val receiver = callInfo.explicitReceiver?.coneTypeOrNull
            val scope = receiver?.classId?.let { registrar.client(session)?.dslScopes?.get(it) }
            if (scope!=null && symbol.name in scope.returnsSelf && (owner==scope.carrier || owner==scope.id) &&
                (symbol.fir.returnTypeRef as? FirResolvedTypeRef)?.coneType?.classId==scope.carrier)
                return CallReturnType(buildResolvedTypeRef { coneType=checkNotNull(receiver) })
        }
        if (symbol.name.asString()=="await" && symbol.callableId.asSingleFqName().asString() in
            setOf("kotlin.js.await","kotlinx.coroutines.await")) {
            val receiver = callInfo.explicitReceiver?.coneTypeOrNull ?: return null
            val flat = receiver.flattenPromise(session)
            if (flat !== receiver && callInfo.typeArguments.isEmpty()) {
                val value = flat.typeArguments.single().type ?: return null
                return CallReturnType(buildResolvedTypeRef { coneType = value })
            }
        }
        if (symbol.promiseMethod()) return CallReturnType(symbol.resolvedReturnTypeRef)
        val host = symbol.hostBinding()
        if (host != null && host.callbacks.isNotEmpty()) {
            val types = mutableMapOf<Int,ConeKotlinType>()
            for ((i,arg) in callInfo.arguments.withIndex()) {
                val named = (arg as? FirNamedArgumentExpression)?.name?.asString()
                val index = if (named!=null) host.parameters.indexOfFirst { it.text==named } else i
                val param = host.parameters.getOrNull(index) ?: continue
                if (param.text !in host.callbacks) continue
                val item = arg.unwrappedCallback()
                if (item is FirCallableReferenceAccess || suspendCallableName.matches(
                        item.coneTypeOrNull?.classId?.asSingleFqName()?.asString().orEmpty()))
                    types[index] = session.builtinTypes.nullableAnyType.coneType
            }
            return specialize(symbol,types)
        }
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
        var source: ProjectionSource? = null
        if (callInfo.arguments.size == 1 && symbol.valueParameterSymbols.size == 1 &&
            symbol.fir.annotations.getAnnotationByClassId(projectionId, session)!=null) {
            val marker = symbol.resolvedAnnotationsWithArguments.getAnnotationByClassId(projectionId, session)
            if (marker != null) {
                val family = with(session) { marker.getStringArgument(Name.identifier("family")) }
                val arg = callInfo.arguments.single()
                val input = ((arg as? FirNamedArgumentExpression)?.expression ?: arg).coneTypeOrNull
                if (!family.isNullOrBlank() && input is ConeClassLikeType && !input.isMarkedNullable && !input.hasError()) {
                    val previous = input.attributes[ProjectionSource::class]?.takeIf { it.family == family }
                    if (with(session) { marker.getBooleanArgument(Name.identifier("restore")) } == true) {
                        // No evidence means ordinary Kotlin inference, including
                        // the identity operation on an already unwrapped value.
                        val raw = previous?.original ?: return null
                        return CallReturnType(buildResolvedTypeRef { coneType = raw })
                    }
                    source = previous ?: ProjectionSource(family, input)
                }
            }
        }
        val binding = symbol.binding(session, registrar,callInfo.explicitReceiver?.coneTypeOrNull) ?: return null
        val client = registrar.client(session) ?: return null
        val args = binding.arguments(callInfo.arguments)
        if (symbol.fir.status.isExternal) {
            // Let K2 resolve a stored suspend function or callable reference
            // without first coercing it to the ordinary Kotlin function stub.
            val adapted = args.mapIndexedNotNull { i, arg ->
                if (arg !is FirCallableReferenceAccess && !suspendCallableName.matches(
                        arg.coneTypeOrNull?.classId?.asSingleFqName()?.asString().orEmpty())) return@mapIndexedNotNull null
                val t = symbol.valueParameterSymbols.getOrNull(i)?.resolvedReturnType ?: return@mapIndexedNotNull null
                val parameter = t.typeArguments.lastOrNull()?.type ?: return@mapIndexedNotNull null
                if (parameter !is ConeTypeParameterType && !parameter.isNullableAny) return@mapIndexedNotNull null
                i to parameter
            }.toMap()
            if (adapted.isNotEmpty()) {
                if (args.any { it is FirAnonymousFunctionExpression }) {
                    val pending = adapted.keys.filter { args[it] is FirCallableReferenceAccess }.associateWith {
                        symbol.valueParameterSymbols[it].resolvedReturnType.typeArguments.size-1
                    }
                    val resolved = client.resolve(binding,args,contextual=true,session=session,pendingReferences=pending)
                    if (resolved is Outcome.Resolved && resolved.type.kind=="context")
                        return contextualize(symbol,resolved.type,client.projection,adapted)
                }
                return specialize(symbol,adapted)
            }
        }
        val response = client.resolve(binding, args, contextual = true,
            carrier = symbol.resultCarrier(binding, session),
            site = callInfo.callSite.source.site(callInfo.containingFile.sourceFile?.path),
            typeArguments = callInfo.typeArguments, session=session) as? Outcome.Resolved
        if (response==null) {
            // A callback nested in a Pair is postponed by K2 until the vararg
            // is complete. Keep this factory call eligible for final refinement.
            if (binding.signature!=null && args.any { it.hasNestedCallback() } &&
                (symbol.resolvedReturnType.classId==inferId || symbol.resolvedReturnType is ConeDynamicType))
                return CallReturnType(symbol.resolvedReturnTypeRef)
            return null
        }
        if (response.type.kind == "context") return contextualize(symbol, response.type, client.projection)
        if (binding.signature != null && symbol.resolvedReturnType.nativeType(session) != null) {
            // A newly allocated carrier retains Kotlin's own constructor type
            // and delegates. Adopt an existing input only on an exact match.
            if (response.type.kind != "input") return null
            val input = args.getOrNull(response.type.text.toInt())?.coneTypeOrNull ?: return null
            if (input.classId != symbol.resolvedReturnType.classId) return null
        }
        val result = returnType(response.type, args, client.projection) ?: return null
        val view = if (source != null && result !is ConeDynamicType)
            result.withAttributes(result.attributes.add(source)) else result
        return CallReturnType(buildResolvedTypeRef { coneType = view })
    }

    // Only the candidate owns these specialized parameters. Mutating the
    // original declaration would leak this call's selection into later calls.
    private fun contextualize(symbol: FirNamedFunctionSymbol, context: TsType, registry: TypeProjection,
                              adapted: Map<Int,ConeKotlinType> = emptyMap()): CallReturnType? {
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
        return specialize(symbol,types+adapted)
    }

    private fun specialize(symbol: FirNamedFunctionSymbol, types: Map<Int,ConeKotlinType>): CallReturnType =
        CallReturnType(symbol.resolvedReturnTypeRef) { candidate ->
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

    // Keep the inferred expression type but dispatch directly to the JS export.
    override fun transform(call: FirFunctionCall, originalSymbol: FirNamedFunctionSymbol): FirFunctionCall {
        val args = call.argumentList.arguments
        if (originalSymbol.promiseMethod()) {
            args.filterIsInstance<FirAnonymousFunctionExpression>().forEach { it.adaptJsLambda() }
            call.promiseResult(session, originalSymbol.name.asString()=="catch")?.let { call.replaceConeTypeOrNull(it) }
        }
        val host = originalSymbol.hostBinding()
        if (host != null && host.callbacks.isNotEmpty()) {
            call.hostCallbacks(host) { arg,_ -> (arg as? FirAnonymousFunctionExpression)?.adaptJsLambda() }
            val parameters = originalSymbol.fir.valueParameters.associateBy { it.name }
            (call.argumentList as? FirResolvedArgumentList)?.mapping?.replaceAll { _, p -> parameters.getValue(p.name) }
        }
        val binding = if (args.any { it.hasNestedCallback() || it is FirAnonymousFunctionExpression || it is FirCallableReferenceAccess ||
                suspendCallableName.matches(it.coneTypeOrNull?.classId?.asSingleFqName()?.asString().orEmpty()) })
            originalSymbol.binding(session, registrar,call.dispatchReceiver?.coneTypeOrNull) else null
        if (binding != null) {
            if (originalSymbol.fir.status.isExternal || originalSymbol.rowKeyOrNull()!=null)
                args.filterIsInstance<FirAnonymousFunctionExpression>().forEach { it.adaptJsLambda() }
            // K2 has now inferred R. Submit the actual function type to TS,
            // then restore parameter identity before the FIR-to-IR conversion.
            val parameters = originalSymbol.fir.valueParameters.associateBy { it.name }
            (call.argumentList as? FirResolvedArgumentList)?.mapping?.replaceAll { _, p -> parameters.getValue(p.name) }
            val client = registrar.client(session)
            val resolvedArgs = binding.arguments(args)
            val final = client?.resolve(binding, resolvedArgs, site = call.source.site(),
                carrier = originalSymbol.resultCarrier(binding, session),
                typeArguments = call.typeArguments, session=session)
            if (final is Outcome.Resolved) {
                returnType(final.type, resolvedArgs, client.projection)?.let { call.replaceConeTypeOrNull(it) }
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

internal fun checkResize(target:ConeKotlinType?,value:FirExpression,reporter:DiagnosticReporter,context:CheckerContext) {
    if (target?.classId!=arrayId || target.attributes[JsResizable::class]==null) return
    val source=value.coneTypeOrNull ?: return
    if (source.classId==arrayId && source.attributes[JsResizable::class]==null)
        with(context) { reporter.reportOn(value.source,FirErrors.UNSUPPORTED,
            "TS2322 Kotlin Array has fixed length. Expected resizable JS ${target.diagnosticName()}.") }
}
