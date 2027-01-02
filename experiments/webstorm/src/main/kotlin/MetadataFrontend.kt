/*
 * Adapted from KSharp standalone/front/ClrSessions.kt and Session.kt and
 * Kotlin 2.5.0 FirMetadataSessionFactory / FirSessionConstructionUtils.
 * Copyright 2010-2023 JetBrains s.r.o. and Kotlin Programming Language contributors.
 * Licensed under the Apache License, Version 2.0.
 */
package dev.kjs.webstorm

import org.jetbrains.kotlin.analyzer.common.CommonDefaultImportsProvider
import org.jetbrains.kotlin.cli.create
import org.jetbrains.kotlin.config.*
import org.jetbrains.kotlin.descriptors.Visibilities
import org.jetbrains.kotlin.diagnostics.Severity
import org.jetbrains.kotlin.diagnostics.impl.DiagnosticsCollectorImpl
import org.jetbrains.kotlin.fir.*
import org.jetbrains.kotlin.fir.analysis.checkers.CliOnlyLanguageVersionSettingsCheckers
import org.jetbrains.kotlin.fir.declarations.FirResolvePhase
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
import org.jetbrains.kotlin.fir.types.resolvedType
import org.jetbrains.kotlin.fir.visitors.FirVisitorVoid
import org.jetbrains.kotlin.library.loader.KlibLoader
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
        val result = resolveAndCheckFir(session, session.buildFirFromKtFiles(listOf(file)), diagnostics)
        check(result.fir.single().source?.psi === file)
        val members = mutableMapOf<Int, List<String>>()
        val references = mutableMapOf<Span, Span>()
        result.fir.single().accept(object : FirVisitorVoid() {
            override fun visitElement(element: FirElement) {
                if (element is FirResolvedNamedReference) {
                    val ref = element.source?.psi as? KtNameReferenceExpression
                    val declaration = element.resolvedSymbol.source?.psi as? KtNamedDeclaration
                    val range = declaration?.nameIdentifier?.textRange
                    if (ref != null && range != null && declaration.containingFile === file) {
                        val from = source.original(ref.textRange.startOffset, ref.textRange.endOffset)
                        val to = source.original(range.startOffset, range.endOffset)
                        if (from != null && to != null) references[from] = to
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
            val range = it.firstRange
            val original = source.original(range.startOffset, range.endOffset) ?: return@mapNotNull null
            Problem(original, it.renderMessage())
        }
        return Report(members, references, errors)
    }
}
