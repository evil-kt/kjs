@file:OptIn(org.jetbrains.kotlin.fir.SessionConfiguration::class,
    org.jetbrains.kotlin.config.MessageCollectorAccess::class,
    org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)

package dev.kjs.dev

import java.io.File
import org.jetbrains.kotlin.KtIoFileSourceFile
import org.jetbrains.kotlin.backend.common.phaser.then
import org.jetbrains.kotlin.backend.common.serialization.IrSerializationSettings
import org.jetbrains.kotlin.cli.common.ExitCode
import org.jetbrains.kotlin.cli.common.arguments.K2JSCompilerArguments
import org.jetbrains.kotlin.cli.common.diagnosticsCollector
import org.jetbrains.kotlin.cli.common.fir.FirDiagnosticsCompilerResultsReporter
import org.jetbrains.kotlin.cli.common.messages.MessageCollector
import org.jetbrains.kotlin.cli.extensionsStorage
import org.jetbrains.kotlin.cli.js.K2JSCompiler
import org.jetbrains.kotlin.cli.pipeline.*
import org.jetbrains.kotlin.cli.pipeline.web.*
import org.jetbrains.kotlin.com.intellij.openapi.Disposable
import org.jetbrains.kotlin.config.*
import org.jetbrains.kotlin.diagnostics.impl.DiagnosticsCollectorImpl
import org.jetbrains.kotlin.fir.*
import org.jetbrains.kotlin.fir.analysis.checkers.CliOnlyLanguageVersionSettingsCheckers
import org.jetbrains.kotlin.fir.extensions.FirExtensionRegistrar
import org.jetbrains.kotlin.fir.extensions.FirExtensionRegistrarAdapter
import org.jetbrains.kotlin.fir.pipeline.*
import org.jetbrains.kotlin.fir.resolve.providers.*
import org.jetbrains.kotlin.fir.resolve.providers.impl.FirBuiltinSyntheticFunctionInterfaceProvider
import org.jetbrains.kotlin.fir.resolve.providers.impl.FirCachingCompositeSymbolProvider
import org.jetbrains.kotlin.fir.resolve.providers.impl.FirProviderImpl
import org.jetbrains.kotlin.fir.resolve.providers.impl.syntheticFunctionInterfacesSymbolProvider
import org.jetbrains.kotlin.fir.session.FirJsSessionFactory
import org.jetbrains.kotlin.fir.session.KmpModuleKind
import org.jetbrains.kotlin.incremental.js.*
import org.jetbrains.kotlin.ir.KtDiagnosticReporterWithImplicitIrBasedContext
import org.jetbrains.kotlin.ir.backend.js.lower.serialization.ir.JsIrModuleSerializer
import org.jetbrains.kotlin.js.config.incrementalDataProvider
import org.jetbrains.kotlin.js.config.incrementalResultsConsumer
import org.jetbrains.kotlin.library.SerializedIrFile

// One resolved project and its library sessions live as long as the PSI
// declaration contract. Never re-resolve a mutable FirFile from an older round.
internal class FirWorkspace : IncrementalDataProvider {
    override val compiledPackageParts = mutableMapOf<File, TranslationResultValue>()
    override val serializedIrFiles = mutableMapOf<File, IrTranslationResultValue>()
    override val serializedIrInlineFiles = mutableMapOf<File, IrTranslationResultValue>()
    private lateinit var base: WebFrontendPipelineArtifact
    private val seed get() = base.frontendOutput.outputs.single()
    val sourceCount get() = seed.fir.size
    val libraryCount get() = seed.session.moduleData.dependencies.map { it.session }.distinct().size
    private var view: Pair<Set<File>, FirSymbolProvider>? = null
    private val pending = linkedSetOf<File>()

    data class Round(val files: List<File>, val fragment: SerializedIrFile?, val stages: List<Long>)

    fun prime(js: K2JSCompiler, args: K2JSCompilerArguments, files: List<File>, messages: MessageCollector, disposable: Disposable) {
        val result = IncrementalResultsConsumerImpl()
        val services = Services.Builder().apply { register(IncrementalResultsConsumer::class.java, result) }.build()
        val capture = object : PipelinePhase<WebFrontendPipelineArtifact, WebFrontendPipelineArtifact>("RetainFir") {
            override fun executePhase(input: WebFrontendPipelineArtifact): WebFrontendPipelineArtifact {
                base = input
                return input
            }
        }
        val pipeline = object : AbstractCliPipeline<K2JSCompilerArguments>() {
            override val defaultPerformanceManager = js.defaultPerformanceManager
            override fun createCompoundPhase(arguments: K2JSCompilerArguments) =
                JsConfigurationPhase then WebFrontendPipelinePhase then capture then
                    FrontendFilesForPluginsGenerationPipelinePhase() then WebFir2IrPipelinePhase then
                    WebKlibInliningPipelinePhase then WebKlibSerializationPipelinePhase
        }
        args.incrementalCompilation = true
        args.freeArgs = files.map { it.absolutePath }
        val code = pipeline.executeAndReturnPipeLineArtifact(args, services, messages, disposable).exitCode
        check(code == ExitCode.OK && !messages.hasErrors()) { "Kotlin frontend failed: $code" }
        save(result)
        check(serializedIrFiles.keys.containsAll(files)) { "Incomplete FIR workspace" }
    }

    private fun save(result: IncrementalResultsConsumerImpl) {
        result.irFileData.keys.forEach { serializedIrInlineFiles.remove(it) }
        compiledPackageParts.putAll(result.packageParts)
        serializedIrFiles.putAll(result.irFileData)
        serializedIrInlineFiles.putAll(result.irInlineFileData)
    }

    // Expose only the pristine FIR declarations outside the current edit.
    // Both the ordinary provider and the dependencies-only provider need the
    // same exclusion. Cache just the last view to bound memory on file switches.
    private fun bindCleanSources(session: FirSession, dirty: Set<File>) {
        val parent = seed.session
        val source = parent.firProvider as FirProviderImpl
        val clean = view?.takeIf { it.first == dirty }?.second ?: run {
            val index = FirProviderImpl(parent, source.kotlinScopeProvider)
            for (file in seed.fir) {
                val path = file.sourceFile?.path
                if (path == null || File(path) !in dirty) index.recordFile(file)
            }
            index.symbolProvider.also { view = dirty to it }
        }
        fun filtered(provider: FirSymbolProvider): FirSymbolProvider {
            val providers = (provider as FirCachingCompositeSymbolProvider).providers
            check(source.symbolProvider in providers) { "Missing project FIR provider" }
            return FirCachingCompositeSymbolProvider(session, providers.map {
                if (it === source.symbolProvider) clean else it
            }, expectedCachesToBeCleanedOnce = true)
        }
        session.register(FirSymbolProvider::class, filtered(session.symbolProvider))
        session.register(DEPENDENCIES_SYMBOL_PROVIDER_QUALIFIED_KEY, filtered(session.dependenciesSymbolProvider))
    }

    fun update(edits: List<File>, messages: MessageCollector, memory: Boolean): Round {
        val start = System.nanoTime()
        // A disk rebase has to include every in-memory change since the last archive.
        val dirty = if (memory) edits else (edits + pending).distinct()
        val result = IncrementalResultsConsumerImpl()
        val collector = DiagnosticsCollectorImpl()
        val config = base.configuration.copy().apply {
            messageCollector = messages
            diagnosticsCollector = collector
            incrementalResultsConsumer = result
            incrementalDataProvider = this@FirWorkspace
        }
        val parent = seed.session
        val old = parent.moduleData
        val module = FirSourceModuleData(old.name, old.dependencies, old.dependsOnDependencies, old.friendDependencies + old, old.platform)
        @Suppress("UNCHECKED_CAST")
        val plugins = config.extensionsStorage!![FirExtensionRegistrarAdapter] as List<FirExtensionRegistrar>
        val session = FirJsSessionFactory.createSourceSession(module, plugins, config, KmpModuleKind.SingleModule) {
            registerComponent(FirBuiltinSyntheticFunctionInterfaceProvider::class, parent.syntheticFunctionInterfacesSymbolProvider)
            useCheckers(CliOnlyLanguageVersionSettingsCheckers)
        }
        bindCleanSources(session, dirty.toSet())
        val opened = System.nanoTime()
        try {
            val output = buildResolveAndCheckFirViaLightTree(session, dirty.map(::KtIoFileSourceFile), collector, null)
            val outputs = listOf(output)
            outputs.runPlatformCheckers(collector)
            check(!collector.hasErrors) { "Kotlin resolution failed" }
            val resolved = System.nanoTime()
            val input = WebFrontendPipelineArtifact(AllModulesFrontendOutput(outputs), config, base.resolvedLibraries, false)
            val generated = FrontendFilesForPluginsGenerationPipelinePhase<WebFrontendPipelineArtifact>().executePhase(input)
            val ir = WebFir2IrPipelinePhase.executePhase(generated)
            check(!collector.hasErrors) { "Kotlin FIR2IR failed" }
            val converted = System.nanoTime()
            val lowered = WebKlibInliningPipelinePhase.executePhase(ir)
            val fragment = if (memory) {
                val reporter = KtDiagnosticReporterWithImplicitIrBasedContext(collector, config.languageVersionSettings)
                val serializer = JsIrModuleSerializer(IrSerializationSettings(config), reporter, lowered.result.irBuiltIns)
                serializer.serializedIrModule(lowered.result.irModuleFragment).files.single().also {
                    check(it.path == dirty.single().path) { "Unexpected IR file: ${it.path}" }
                }
            } else {
                WebKlibSerializationPipelinePhase.executePhase(lowered)
                null
            }
            check(!collector.hasErrors && !messages.hasErrors()) { "Kotlin KLIB failed" }
            if (memory) pending.addAll(dirty) else {
                save(result)
                pending.clear()
            }
            val stages = listOf(opened - start, resolved - opened, converted - resolved, System.nanoTime() - converted)
            return Round(dirty, fragment, stages.map { it / 1_000_000 })
        } finally {
            FirDiagnosticsCompilerResultsReporter.reportToMessageCollector(collector, config)
        }
    }
}
