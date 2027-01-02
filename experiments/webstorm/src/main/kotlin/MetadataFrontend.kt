/*
 * Adapted from KSharp standalone/front/ClrSessions.kt and Session.kt and
 * Kotlin 2.5.0 FirMetadataSessionFactory / FirSessionConstructionUtils.
 * Copyright 2010-2023 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Licensed under the Apache License, Version 2.0.
 */
package dev.kjs.webstorm

import com.intellij.psi.PsiFileFactory
import org.jetbrains.kotlin.KtSourceElement
import org.jetbrains.kotlin.analyzer.common.CommonDefaultImportsProvider
import org.jetbrains.kotlin.cli.create
import org.jetbrains.kotlin.config.*
import org.jetbrains.kotlin.descriptors.Visibilities
import org.jetbrains.kotlin.diagnostics.KtDiagnosticWithSource
import org.jetbrains.kotlin.diagnostics.Severity
import org.jetbrains.kotlin.diagnostics.impl.DiagnosticsCollectorImpl
import org.jetbrains.kotlin.fir.*
import org.jetbrains.kotlin.fir.analysis.checkers.CliOnlyLanguageVersionSettingsCheckers
import org.jetbrains.kotlin.fir.declarations.FirResolvePhase
import org.jetbrains.kotlin.fir.declarations.getAnnotationByClassId
import org.jetbrains.kotlin.fir.declarations.getStringArgument
import org.jetbrains.kotlin.fir.expressions.FirExpression
import org.jetbrains.kotlin.fir.pipeline.buildFirFromKtFiles
import org.jetbrains.kotlin.fir.pipeline.resolveAndCheckFir
import org.jetbrains.kotlin.fir.references.FirResolvedNamedReference
import org.jetbrains.kotlin.fir.resolve.providers.FirSymbolProvider
import org.jetbrains.kotlin.fir.resolve.providers.impl.*
import org.jetbrains.kotlin.fir.resolve.scope
import org.jetbrains.kotlin.fir.scopes.*
import org.jetbrains.kotlin.fir.scopes.impl.FirEnumEntriesSupport
import org.jetbrains.kotlin.fir.session.*
import org.jetbrains.kotlin.fir.symbols.impl.FirConstructorSymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirNamedFunctionSymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirPropertySymbol
import org.jetbrains.kotlin.fir.symbols.impl.FirValueParameterSymbol
import org.jetbrains.kotlin.fir.types.resolvedType
import org.jetbrains.kotlin.fir.visitors.FirVisitorVoid
import org.jetbrains.kotlin.idea.KotlinFileType
import org.jetbrains.kotlin.library.loader.KlibLoader
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.name.Name
import org.jetbrains.kotlin.platform.SimplePlatform
import org.jetbrains.kotlin.platform.TargetPlatform
import org.jetbrains.kotlin.psi
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtQualifiedExpression

// Metadata-only experiment. No CLR providers, IDE Java plugin or JS backend.
private object KjsMetadata : SimplePlatform("kjs") {
    override val oldFashionedDescription: String get() = "kjs metadata"
}

private val jsSignatureId = ClassId.topLevel(FqName("dev.kjs.JsSignature"))

// Only named imports identify a TS export. Alias spelling at the call site
// and inline call signatures carry no information about its declaration.
private fun FirNamedFunctionSymbol.importSignature(session: FirSession): String? {
    val annotation = resolvedAnnotationsWithArguments.getAnnotationByClassId(jsSignatureId, session) ?: return null
    return with(session) { annotation.getStringArgument(Name.identifier("value")) }
        ?.trim()?.takeIf { it.startsWith("typeof") }
}

@OptIn(SessionConfiguration::class)
internal class MetadataFrontend(paths: List<String>) : FirAbstractSessionFactory<Unit>() {
    override val isFactoryForMetadataCompilation = true
    override val requiresSpecialSetupOfSourceProvidersInHmppCompilation = false
    override fun FirSession.registerLibrarySessionComponents(c: Unit) = register(FirEnumEntriesSupport(this))
    override fun FirSession.registerSourceSessionComponents(c: Unit) {}
    override fun FirSessionConfigurator.registerPlatformCheckers() {}
    override fun FirSessionConfigurator.registerExtraPlatformCheckers() {}
    override fun createKotlinScopeProviderForLibrarySession() = FirKotlinScopeProvider()
    override fun createKotlinScopeProviderForSourceSession(moduleData: FirModuleData, languageVersionSettings: LanguageVersionSettings) =
        FirKotlinScopeProvider()

    override fun createPlatformSpecificSharedProviders(session: FirSession, moduleData: FirModuleData,
        scopeProvider: FirKotlinScopeProvider, context: Unit): List<FirSymbolProvider> =
        listOfNotNull(FirFallbackBuiltinSymbolProvider(session, moduleData, scopeProvider),
            FirCloneableSymbolProvider(session, moduleData, scopeProvider),
            FirNonErrorSymbolProvider.createIfRichErrorsEnabled(session, moduleData, scopeProvider))

    private val name = Name.special("<kjs>")
    private val settings = LanguageVersionSettingsImpl.DEFAULT
    private val deps = DependencyListForCliModule.build(name) { dependencies(paths) }
    private val shared = createSharedLibrarySession(name, Unit, settings, emptyList())

    init {
        val libraries = KlibLoader { libraryPaths(paths) }.load().librariesStdlibFirst
        check(libraries.size == paths.size) { "Expected ${paths.size} KLIBs, loaded ${libraries.size}" }
        createLibrarySession(Unit, shared, deps.moduleDataProvider, settings, emptyList(), false) { session, scopes ->
            listOf(KlibBasedSymbolProvider(session, deps.moduleDataProvider, scopes, libraries))
        }
    }

    fun analyze(file: KtFile, source: Projection): Report {
        val config = CompilerConfiguration.create().apply {
            put(CommonConfigurationKeys.LANGUAGE_VERSION_SETTINGS, settings)
            put(CommonConfigurationKeys.MODULE_NAME, "kjs")
        }
        val module = FirSourceModuleData(name, deps.regularDependencies, deps.dependsOnDependencies,
            deps.friendDependencies, TargetPlatform(setOf(KjsMetadata)), isCommon = true)
        val session = createSourceSession(module, Unit, emptyList(), config, KmpModuleKind.SingleModule, {
            registerComponent(FirBuiltinSyntheticFunctionInterfaceProvider::class, shared.syntheticFunctionInterfacesSymbolProvider)
            registerComponent(FirDefaultImportsProviderHolder::class, FirDefaultImportsProviderHolder.of(CommonDefaultImportsProvider))
            useCheckers(CliOnlyLanguageVersionSettingsCheckers)
        }) { _, _, symbols, generated -> SourceProviders(listOfNotNull(symbols, generated), null) }
        session.register(FirEnumEntriesSupport(session))
        val diagnostics = DiagnosticsCollectorImpl()
        // Keep each generated npm package in its own file. FIR resolves imports,
        // aliases and shadowing against the same declarations used by kjs.
        val factory = PsiFileFactory.getInstance(file.project)
        val bindings = source.model.bindings.mapIndexed { i, binding ->
            val kt = factory.createFileFromText("Npm$i.kt", KotlinFileType.INSTANCE, binding.code) as KtFile
            kt to binding.definitions
        }.toMap()
        val result = resolveAndCheckFir(session, session.buildFirFromKtFiles(listOf(file) + bindings.keys), diagnostics)
        val draft = result.fir.single { it.source?.psi === file }
        val members = mutableMapOf<Int, List<String>>()
        val references = mutableMapOf<Span, Reference>()
        draft.accept(object : FirVisitorVoid() {
            override fun visitElement(element: FirElement) {
                if (element is FirResolvedNamedReference) {
                    val ref = element.source?.psi as? KtNameReferenceExpression
                    val from = ref?.textRange?.let { source.original(it.startOffset, it.endOffset) }
                    if (from != null) {
                        val symbol = element.resolvedSymbol
                        val declaration = symbol.source?.psi as? KtNamedDeclaration
                        val target = declaration?.takeIf { it.containingFile === file }?.nameIdentifier?.textRange
                            ?.let { source.original(it.startOffset, it.endOffset) }
                        val kind = when (symbol) {
                            is FirConstructorSymbol -> SymbolKind.CONSTRUCTOR
                            is FirNamedFunctionSymbol -> SymbolKind.FUNCTION
                            is FirValueParameterSymbol -> SymbolKind.PARAMETER
                            // Classes inside the setup wrapper are local too.
                            // Their instance fields still have a dispatch receiver.
                            is FirPropertySymbol -> if (symbol.isLocal && symbol.dispatchReceiverType == null)
                                SymbolKind.LOCAL else SymbolKind.PROPERTY
                            else -> null
                        }
                        val signature = if (declaration == null && symbol is FirNamedFunctionSymbol)
                            symbol.importSignature(session) else null
                        val npmTarget = declaration?.let { bindings[it.containingKtFile]?.get(it.name) }
                        references[from] = Reference(target, kind, signature, npmTarget)
                    }
                }
                if (element is FirExpression) {
                    val ref = element.source?.psi
                    val access = ref?.parent as? KtQualifiedExpression
                    if (access != null && ref === access.receiverExpression) {
                        val scope = element.resolvedType.scope(session, result.scopeSession,
                            CallableCopyTypeCalculator.DoNothing, FirResolvePhase.STATUS)
                        if (scope != null) {
                            val names = mutableListOf<String>()
                            for (key in scope.getCallableNames()) {
                                scope.processPropertiesByName(key) { prop ->
                                    if (prop.resolvedStatus.visibility == Visibilities.Public) names += key.asString()
                                }
                            }
                            val dot = access.operationTokenNode.textRange.endOffset - 1
                            source.original(dot, dot + 1)?.let { members[it.start] = names.distinct() }
                        }
                    }
                }
                element.acceptChildren(this)
            }
        })
        val errors = diagnostics.diagnostics.filter { it.severity == Severity.ERROR }.mapNotNull {
            val element = (it as? KtDiagnosticWithSource)?.element as? KtSourceElement
            if (element?.psi?.containingFile !== file) return@mapNotNull null
            val range = it.firstRange
            val original = source.original(range.startOffset, range.endOffset) ?: return@mapNotNull null
            Problem(original, it.renderMessage())
        }
        return Report(members, references, errors)
    }
}
