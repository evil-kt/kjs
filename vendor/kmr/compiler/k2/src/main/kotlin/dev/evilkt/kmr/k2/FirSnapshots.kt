@file:OptIn(org.jetbrains.kotlin.fir.symbols.SymbolInternals::class,
    org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)

package dev.evilkt.kmr.k2

import dev.evilkt.kmr.compiler.*
import dev.evilkt.kmr.type.*
import org.jetbrains.kotlin.KtFakeSourceElementKind
import org.jetbrains.kotlin.KtRealSourceElementKind
import org.jetbrains.kotlin.KtSourceElement
import org.jetbrains.kotlin.fir.expressions.*
import org.jetbrains.kotlin.fir.expressions.impl.FirResolvedArgumentList
import org.jetbrains.kotlin.descriptors.Visibilities
import org.jetbrains.kotlin.fir.FirElement
import org.jetbrains.kotlin.fir.contracts.FirResolvedContractDescription
import org.jetbrains.kotlin.fir.unwrapSubstitutionOverrides
import org.jetbrains.kotlin.fir.declarations.*
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.types.*
import org.jetbrains.kotlin.fir.visitors.FirVisitorVoid
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.types.model.TypeParameterMarker

/** A display-only placeholder for FIR forms the portable type graph cannot represent yet. */
data class UnsupportedType(val description: String) : KType

/**
 * Read a resolved tree in its owner's session, before FIR2IR or another pass
 * mutates it. The application selects user files and headers by supplying a
 * logical path. Returning null excludes e.g. the target's built-in sources.
 * No native file, session or symbol is retained by the result.
 */
object FirSnapshots {
    fun capture(
        module: String,
        files: List<FirFile>,
        diagnostics: List<Diagnostic> = emptyList(),
        reused: Set<String> = emptySet(),
        signatureAliases: Map<String, String> = emptyMap(),
        path: (FirFile) -> String?
    ): FrontendResult {
        val selected = linkedMapOf<FirFile, String>()
        val seen = hashSetOf<String>()
        for (file in files) {
            val key = path(file) ?: continue
            require(key.isNotBlank() && seen.add(key)) { "Missing or duplicate FIR path '$key' in $module" }
            selected[file] = key
        }
        require(seen.containsAll(reused)) { "Retained files outside $module" }
        return Reader(module, signatureAliases).read(selected, diagnostics.toList(), reused)
    }
}

private class Reader(private val module: String, private val signatureAliases: Map<String, String>) {
    private val positions = mutableMapOf<SymbolId, Span>()
    private val targets = mutableMapOf<FirDeclaration, Span>()
    private val refs = mutableListOf<Reference>()
    private val parameters = mutableMapOf<TypeParameterMarker, TypeParameter>()
    private val bounds = mutableMapOf<TypeParameter, List<FirTypeRef>>()

    private fun id(classId: ClassId): SymbolId {
        val fq = classId.asSingleFqName().asString()
        return SymbolId(if (fq.startsWith("kotlin.")) "kotlin" else module, fq)
    }

    private fun projection(p: ConeTypeProjection): KType = when (p) {
        is ConeKotlinType -> convert(p)
        is ConeStarProjection -> StarProjection
        is ConeKotlinTypeProjectionIn -> ProjectedType(dev.evilkt.kmr.type.ProjectionKind.IN, convert(p.type))
        is ConeKotlinTypeProjectionOut -> ProjectedType(dev.evilkt.kmr.type.ProjectionKind.OUT, convert(p.type))
        else -> UnsupportedType(p.toString())
    }

    private fun convert(type: ConeKotlinType): KType {
        val value = when (type) {
            is ConeFlexibleType -> return FlexibleType(convert(type.lowerBound), convert(type.upperBound))
            is ConeErrorType -> UnsupportedType(type.toString())
            is ConeDefinitelyNotNullType -> DefinitelyNotNull(convert(type.original))
            is ConeIntersectionType -> Intersection(type.intersectedTypes.map(::convert))
            is ConeTypeParameterType -> parameters[type.lookupTag] ?: UnsupportedType(type.toString())
            // K2 can use a fresh capture for an inferred argument (e.g. the key in
            // MutableMap<in K, V>.getOrPut). Detach the original projection and its binder.
            is ConeCapturedType -> projection(type.constructor.projection)
            is ConeClassLikeType -> ClassType(id(type.lookupTag.classId), type.typeArguments.map(::projection))
            else -> UnsupportedType(type.toString())
        }
        return if (type.isMarkedNullable) NullableType(value) else value
    }

    private fun register(id: SymbolId, params: List<FirTypeParameterRef>) {
        params.forEachIndexed { i, p ->
            val parameter = TypeParameter(id, i)
            parameters[p.symbol.toLookupTag()] = parameter
            bounds[parameter] = p.symbol.fir.bounds
        }
    }

    @OptIn(UnresolvedExpressionTypeAccess::class)
    private fun layout(call: FirFunctionCall, fn: FirFunction): ArgumentLayout? {
        val formals = fn.valueParameters
        if (formals.isEmpty()) return null
        val args = call.argumentList as? FirResolvedArgumentList ?: return null
        val vararg = formals.indexOfFirst { it.isVararg }
        val defaults = formals.indices.filter { formals[it].defaultValue != null }
        // Resolved FIR may have stripped FirNamedArgumentExpression wrappers. Trust the
        // source-ordered mapping rather than looking for syntax wrappers after resolution.
        if (vararg < 0 && defaults.isEmpty() && args.mapping.size == formals.size &&
            args.mapping.values.withIndex().all { (i, p) -> p.name == formals[i].name }) return null
        val names = formals.map { it.name.asString() }
        val slots = mutableListOf<Int>()
        var element: KType? = null
        for ((argument, parameter) in args.mapping) {
            val index = names.indexOf(parameter.name.asString())
            if (index < 0) return null
            if (argument is FirVarargArgumentsExpression) {
                element = argument.coneElementTypeOrNull?.let(::convert)
                repeat(argument.arguments.size) { slots.add(index) }
            } else slots.add(index)
        }
        return ArgumentLayout(names, slots, defaults, vararg, element)
    }

    private fun FirExpression?.implicitThis(): Boolean = when (this) {
        is FirThisReceiverExpression -> isImplicit
        is FirSmartCastExpression -> originalExpression.implicitThis()
        else -> false
    }

    private fun KtSourceElement.range(path: String) = Span(path, startOffset, endOffset)

    // Source and deserialized library symbols have different identities. Only the
    // declaration's type binders may participate, never the caller's inferred types.
    private val signatures = java.util.IdentityHashMap<FirNamedFunction, String>()
    private fun FirFunction.inlineInfo(): InlineInfo? {
        if (this !is FirNamedFunction || !status.isInline) return null
        return InlineInfo(
            typeParameters.indices.filter { typeParameters[it].symbol.fir.isReified },
            valueParameters.indices.filter { valueParameters[it].isNoinline },
            valueParameters.indices.filter { valueParameters[it].isCrossinline })
    }

    private fun signature(fn: FirNamedFunction): String? {
        val name = fn.symbol.callableId
        if (name.isLocal || name.classId != null) return null
        return signatures.getOrPut(fn) {
            fun render(t: ConeKotlinType): String = when (t) {
                is ConeDefinitelyNotNullType -> render(t.original) + " & kotlin.Any"
                is ConeTypeParameterType -> "#" + fn.typeParameters.indexOfFirst { it.symbol.toLookupTag() == t.lookupTag }
                is ConeClassLikeType -> t.lookupTag.classId.asSingleFqName().asString().let { signatureAliases[it] ?: it } +
                    if (t.typeArguments.isEmpty()) "" else t.typeArguments.joinToString(",", "<", ">") {
                        when (it) {
                            is ConeKotlinType -> render(it)
                            is ConeKotlinTypeProjection -> it.kind.toString() + " " + render(it.type)
                            else -> "*"
                        }
                    }
                else -> t.toString()
            } + if (t.isMarkedNullable) "?" else ""
            buildString {
                append(name.asSingleFqName().asString()).append('<').append(fn.typeParameters.size).append('>')
                fn.receiverParameter?.let { append('@').append(render(it.typeRef.coneType)) }
                append(fn.valueParameters.joinToString(",", "(", ")") {
                    (if (it.isVararg) "vararg " else "") + render(it.returnTypeRef.coneType)
                })
            }
        }
    }

    private fun callableKey(node: FirCallableDeclaration): SymbolId {
        val name = requireNotNull(node.symbol.callableId)
        val receiver = node.receiverParameter?.typeRef?.coneType
        return SymbolId(module, buildString {
            append(name.asSingleFqName().asString())
            if (receiver != null) append("@").append(receiver)
            if (node is FirNamedFunction) {
                append("(").append(node.valueParameters.joinToString(",") { it.returnTypeRef.coneType.toString() }).append(")")
            }
        })
    }

    private fun visible(node: FirDeclaration): Boolean {
        val status = (node as? FirMemberDeclaration)?.status ?: return false
        return status.visibility == Visibilities.Public || status.visibility == Visibilities.Internal
    }

    private fun declaration(node: FirDeclaration, path: String): Declaration? {
        val span = node.source?.range(path) ?: return null
        val declaration = when (node) {
            is FirRegularClass -> {
                val key = id(node.symbol.classId)
                register(key, node.typeParameters)
                ClassDeclaration(key, node.name.asString(), node.typeParameters.size,
                    node.superTypeRefs.map { convert(it.coneType) },
                    node.declarations.filter(::visible).mapNotNull { declaration(it, path) })
            }
            is FirNamedFunction, is FirProperty -> {
                val callable = node as FirCallableDeclaration
                val receiver = callable.receiverParameter?.typeRef?.coneType
                val args = (node as? FirNamedFunction)?.valueParameters.orEmpty()
                val name = callable.symbol.callableId ?: return null
                val key = callableKey(callable)
                register(key, callable.typeParameters)
                val result = convert(callable.returnTypeRef.coneType)
                val extension = receiver?.let(::convert)
                if (node is FirProperty) {
                    PropertyDeclaration(key, name.callableName.asString(), result,
                        if (node.isVar && node.setter?.let(::visible) != false) result else null,
                        node.typeParameters.size, extension)
                } else {
                    FunctionDeclaration(key, name.callableName.asString(), result,
                        args.map { convert(it.returnTypeRef.coneType) }, callable.typeParameters.size, extension)
                }
            }
            else -> return null
        }
        targets[node] = span
        positions[declaration.id] = span
        return declaration
    }

    private fun target(node: FirDeclaration): Span? =
        targets[node] ?: (node as? FirCallableDeclaration)?.let { targets[it.unwrapSubstitutionOverrides()] }

    private fun FirFunctionCall.operatorTarget(): PropertyOperator? {
        val symbol = (calleeReference as? FirResolvedNamedReference)?.resolvedSymbol ?: return null
        val decl = symbol.fir as? FirCallableDeclaration ?: return null
        val id = decl.symbol.callableId ?: return null
        return PropertyOperator(id.asSingleFqName().asString(), target(decl))
    }

    // K2 inserts getValue/setValue in synthetic accessors. Use their resolved targets,
    // including extension operators, rather than reconstructing overload resolution.
    private fun operatorIn(accessor: FirPropertyAccessor?): PropertyOperator? {
        val body = accessor?.body ?: return null
        var result: PropertyOperator? = null
        body.accept(object : FirVisitorVoid() {
            override fun visitElement(element: FirElement) { if (result == null) element.acceptChildren(this) }
            override fun visitFunctionCall(functionCall: FirFunctionCall) {
                result = functionCall.operatorTarget()
            }
        })
        return result
    }

    private fun propertyInfo(node: FirProperty, origin: Span): PropertyInfo {
        val delegate = node.delegate?.let { delegate ->
            val wrapped = delegate as? FirWrappedDelegateExpression
            val expression = wrapped?.expression ?: delegate
            val provider = wrapped?.provideDelegateCall ?: (delegate as? FirFunctionCall)
                ?.takeIf { it.calleeReference.name.asString() == "provideDelegate" && it.source?.kind != KtRealSourceElementKind }
            val span = expression.source?.range(origin.path) ?: origin
            PropertyDelegate(span, convert(delegate.resolvedType), provider?.operatorTarget(),
                operatorIn(node.getter), operatorIn(node.setter))
        }
        return PropertyInfo(origin, node.name.asString(), convert(node.returnTypeRef.coneType),
            node.isVar, delegate, node.getter?.source?.kind == KtRealSourceElementKind)
    }

    fun read(paths: Map<FirFile, String>, diagnostics: List<Diagnostic>, reused: Set<String>): FrontendResult {
        // Preserve the source identity of a renamed import across the FIR / portable boundary.
        val packages = mutableMapOf<String, MutableList<Declaration>>()
        val filesBySource = paths.mapValues { (file, path) ->
            val pkg = packages.getOrPut(file.packageDirective.packageFqName.asString()) { mutableListOf() }
            val exports = mutableListOf<Binding>()
            val declarations = file.declarations.mapNotNull { node ->
                val item = declaration(node, path) ?: return@mapNotNull null
                if (visible(node)) pkg.add(item)
                if ((node as? FirMemberDeclaration)?.status?.visibility == Visibilities.Public) {
                    exports.add(Binding(item))
                }
                item
            }
            KFile(path, declarations, exports = exports)
        }
        val models = filesBySource.map { (file, model) ->
            val imports = file.imports.flatMap { directive ->
                val fq = directive.importedFqName ?: return@flatMap emptyList()
                if (directive.isAllUnder) return@flatMap emptyList()
                val name = fq.shortName().asString()
                val alias = directive.aliasName?.asString() ?: name
                packages[fq.parent().asString()].orEmpty().filter { it.name == name }.map { Binding(it, alias) }
            }
            model.copy(imports = imports)
        }
        // Properties can be referenced before declaration, including from a different file.
        val properties = linkedMapOf<FirProperty, Span>()
        val functions = mutableListOf<FunctionShape>()
        val callableSources = mutableMapOf<FirDeclaration, Span>()
        val calls = mutableListOf<CallSite>()
        val returns = mutableListOf<ReturnSite>()
        val expressionTypes = mutableMapOf<Span, KType>()
        for ((file, path) in paths) {
            file.accept(object : FirVisitorVoid() {
                override fun visitElement(element: FirElement) = element.acceptChildren(this)
                private fun record(fn: FirFunction) {
                    val site = fn.source?.range(path) ?: return
                    callableSources[fn] = site
                    if (fn.source?.kind != KtRealSourceElementKind) return
                    // A non-exported method still owns its type parameters. The owner
                    // is needed when interpreting inferred results inside the body.
                    if (fn is FirNamedFunction && fn.typeParameters.isNotEmpty() && fn !in targets &&
                        !fn.symbol.callableId.isLocal) {
                        val key = callableKey(fn)
                        positions[key] = site
                        register(key, fn.typeParameters)
                    }
                    if (path in reused) return
                    functions += FunctionShape(site, fn.valueParameters.map { convert(it.returnTypeRef.coneType) },
                        convert(fn.returnTypeRef.coneType), fn.status.isSuspend, fn is FirAnonymousFunction,
                        (fn as? FirNamedFunction)?.let(::signature), fn.receiverParameter?.let { convert(it.typeRef.coneType) },
                        (fn as? FirNamedFunction)?.contractDescription is FirResolvedContractDescription,
                        fn.body != null, fn.status.isExpect, fn.inlineInfo(), fn.status.isActual)
                }
                override fun visitNamedFunction(namedFunction: FirNamedFunction) {
                    record(namedFunction)
                    if (path !in reused) namedFunction.acceptChildren(this)
                }
                override fun visitConstructor(constructor: FirConstructor) {
                    record(constructor)
                    if (path !in reused) constructor.acceptChildren(this)
                }
                override fun visitAnonymousFunction(anonymousFunction: FirAnonymousFunction) {
                    record(anonymousFunction)
                    if (path !in reused) anonymousFunction.acceptChildren(this)
                }
                override fun visitProperty(property: FirProperty) {
                    // A private constructor property still has a real source parameter.
                    // Retain the span for references without exporting a public member.
                    property.source?.takeIf { it.kind == KtFakeSourceElementKind.PropertyFromParameter }?.let {
                        callableSources[property] = it.range(path)
                    }
                    property.source?.takeIf { it.kind == KtRealSourceElementKind }?.let { source ->
                        val span = source.range(path)
                        targets[property] = span
                        if (path !in reused) properties[property] = span
                    }
                    if (path !in reused) property.acceptChildren(this)
                }
            })
        }
        val propertyRefs = mutableListOf<PropertyReference>()
        val accesses = mutableListOf<LibraryAccess>()
        for ((file, path) in paths) {
            if (path in reused) continue
            file.accept(object : FirVisitorVoid() {
                override fun visitCallableReferenceAccess(callableReferenceAccess: FirCallableReferenceAccess) {
                    val ref = callableReferenceAccess
                    val use = ref.source?.takeIf { it.kind == KtRealSourceElementKind }?.range(path)
                    val symbol = (ref.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol
                    if (use != null && symbol?.fir is FirNamedFunction) {
                        val function = (symbol.fir as FirNamedFunction).unwrapSubstitutionOverrides()
                        val origin = target(function) ?: callableSources[function]
                        if (origin != null) refs += Reference(ref.calleeReference.source?.range(path) ?: use, origin)
                    }
                    if (use != null && symbol?.fir is FirProperty) {
                        val property = symbol.fir as FirProperty
                        val type = convert(ref.resolvedType).propertyReferenceType()
                        if (type != null) {
                            val target = target(property)
                            propertyRefs += PropertyReference(use, property.name.asString(), target, type)
                            if (target != null) refs += Reference(ref.calleeReference.source?.range(path) ?: use, target)
                        }
                    }
                    ref.acceptChildren(this)
                }

                @OptIn(UnresolvedExpressionTypeAccess::class)
                override fun visitElement(element: FirElement) {
                    if (element is FirReturnExpression && element.source?.kind == KtRealSourceElementKind) {
                        val destination = callableSources[element.target.labeledElement]
                        if (destination != null) returns += ReturnSite(element.source!!.range(path), destination)
                    }
                    if (element is FirExpression) {
                        val source = if (element is FirSmartCastExpression && element.isStable)
                            element.originalExpression.source else element.source
                        val type = element.coneTypeOrNull
                        if (source?.kind == KtRealSourceElementKind && type != null && type !is ConeErrorType) {
                            // A Unit-returning lambda can share its last statement's range with
                            // a coercion block. Keep the actual value type for expression consumers.
                            val span = source.range(path)
                            val outer = expressionTypes[span]
                            if (outer == null || (outer as? ClassType)?.classifier?.key == "kotlin.Unit")
                                expressionTypes[span] = convert(type)
                        }
                    }
                    if (element is FirFunctionCall || element is FirPropertyAccessExpression) {
                        val access = element
                        // Preserve operator and safe-call targets even when FIR has replaced
                        // their source node. Expression types still belong to the original syntax.
                        val source = access.source?.takeIf {
                            it.kind == KtRealSourceElementKind || it.kind == KtFakeSourceElementKind.DesugaredSafeCallExpression ||
                                it.kind is KtFakeSourceElementKind.DesugaredAugmentedAssign
                        }
                        val callee = (access.calleeReference as? FirResolvedNamedReference)?.resolvedSymbol
                        val declaration = (callee?.fir as? FirCallableDeclaration)?.unwrapSubstitutionOverrides()
                        val id = declaration?.symbol?.callableId
                        if (source != null && declaration != null) {
                            val site = access.calleeReference.source ?: source
                            calls += CallSite(site.range(path), target(declaration) ?: callableSources[declaration],
                                id?.asSingleFqName()?.asString(), convert(access.resolvedType),
                                access.explicitReceiver?.let { convert(it.resolvedType) },
                                declaration.status.isSuspend, access.typeArguments.mapNotNull {
                                    (it as? FirTypeProjectionWithVariance)?.typeRef?.let { ref -> convert(ref.coneType) }
                                }, (declaration as? FirNamedFunction)?.let(::signature),
                                access.explicitReceiver == null &&
                                    (access.extensionReceiver.implicitThis() || access.dispatchReceiver.implicitThis()),
                                (declaration as? FirFunction)?.inlineInfo(),
                                if (access is FirFunctionCall && declaration is FirFunction) layout(access, declaration) else null)
                        }
                        if (source != null && declaration?.source == null &&
                            id != null && !id.isLocal) {
                            val parameters = (declaration as? FirNamedFunction)?.valueParameters.orEmpty()
                            accesses += LibraryAccess(source.range(path), id.asSingleFqName().asString(),
                                convert(access.resolvedType), parameters.map { convert(it.returnTypeRef.coneType) })
                        }
                    }
                    element.acceptChildren(this)
                }
                override fun visitResolvedNamedReference(resolvedNamedReference: FirResolvedNamedReference) {
                    val use = resolvedNamedReference.source?.range(path) ?: return
                    val resolved = resolvedNamedReference.resolvedSymbol.fir
                    val target = target(resolved) ?: when (resolved) {
                        is FirNamedFunction, is FirProperty -> callableSources[resolved]
                        else -> null
                    } ?: return
                    refs += Reference(use, target)
                }
            })
        }
        return FrontendResult(models, diagnostics, positions, refs.distinct(),
            properties.map { (property, span) -> propertyInfo(property, span) }, propertyRefs.distinct(),
            accesses.distinct(), functions.distinct(), calls.distinct(), expressionTypes,
            bounds.mapValues { (_, refs) -> refs.mapNotNull { it.coneTypeOrNull?.let(::convert) } }, returns = returns)
    }
}
