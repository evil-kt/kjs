@file:OptIn(org.jetbrains.kotlin.fir.SessionConfiguration::class,
    org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class,
    org.jetbrains.kotlin.config.MessageCollectorAccess::class,
    org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)

package dev.kjs.dev

import java.io.File
import org.jetbrains.kotlin.ir.IrElement
import org.jetbrains.kotlin.ir.declarations.IrMutableAnnotationContainer
import org.jetbrains.kotlin.ir.visitors.IrVisitorVoid
import org.jetbrains.kotlin.ir.visitors.acceptChildrenVoid
import org.jetbrains.kotlin.ir.util.fqNameWhenAvailable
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
import org.jetbrains.kotlin.fir.declarations.FirFile
import org.jetbrains.kotlin.fir.declarations.FirNamedFunction
import org.jetbrains.kotlin.fir.declarations.FirProperty
import org.jetbrains.kotlin.fir.declarations.FirCallableDeclaration
import org.jetbrains.kotlin.fir.declarations.FirRegularClass
import org.jetbrains.kotlin.fir.types.*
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
internal class FirWorkspace(private val perFile: Boolean) : IncrementalDataProvider {
    override val compiledPackageParts = mutableMapOf<File, TranslationResultValue>()
    override val serializedIrFiles = mutableMapOf<File, IrTranslationResultValue>()
    override val serializedIrInlineFiles = mutableMapOf<File, IrTranslationResultValue>()
    private val views=dev.kjs.cli.Frontend.load()
    private lateinit var base: WebFrontendPipelineArtifact
    private val seed get() = base.frontendOutput.outputs.last()
    val sourceCount get() = current.size
    val libraryCount get() = seed.session.moduleData.dependencies.map { it.session }.distinct().size
    private var view: Pair<Set<File>, FirSymbolProvider>? = null
    private val pending = linkedSetOf<File>()
    private val results = mutableMapOf<File,Map<Lookup,ConeKotlinType>>()
    private val current = mutableMapOf<File,FirFile>()
    val initialLookups = SourceLookups()

    // An inferred expression body is safe to omit from the PSI contract only
    // if we re-check its type against the original session before IR lowering.
    // Leave overloads, type parameters, projections and complex results cold.
    class ResultChanged : RuntimeException()
    fun checkedResults(file: File) = results[file].orEmpty().keys
        .filter { it.scope == current[file]?.packageDirective?.packageFqName?.asString() }
        .mapTo(mutableSetOf()) { it.name }
    @OptIn(org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess::class)
    private fun simpleResults(file: FirFile): Map<Lookup,ConeKotlinType> {
        val allowed = setOf("kotlin.String","kotlin.Boolean","kotlin.Byte","kotlin.Short","kotlin.Int",
            "kotlin.Long","kotlin.Float","kotlin.Double","kotlin.Char","kotlin.Unit")
        val functions = (file.declarations + file.declarations.filterIsInstance<FirRegularClass>().flatMap { it.declarations })
            .filterIsInstance<FirCallableDeclaration>().filter { it is FirNamedFunction || it is FirProperty }
            .groupBy {
                val id = checkNotNull(it.symbol.callableId)
                Lookup(id.classId?.asSingleFqName()?.asString() ?: id.packageName.asString(),id.callableName.asString())
            }
        return buildMap {
            for ((name, overloads) in functions) {
                val fn = overloads.singleOrNull() ?: continue
                val type = (fn.returnTypeRef as? FirResolvedTypeRef)?.coneType as? ConeClassLikeType ?: continue
                if (type.attributes.none() && type.classId?.asSingleFqName()?.asString() in allowed)
                    put(name,type)
            }
        }
    }

    data class Round(val files: List<File>, val fragments: List<SerializedIrFile>?, val stages: List<Long>,
                     val lookups: SourceLookups, val resolved: List<FirFile>)

    fun accept(round: Round, plan: SourceAbi.Plan) {
        // A body-only edit leaves the cached declaration environment valid.
        if (plan.names.isEmpty() && plan.edits.isEmpty() && plan.removed.isEmpty()) return
        for (path in plan.removed) {
            current.remove(path)
            results.remove(path)
            pending.remove(path)
            compiledPackageParts.remove(path)
            serializedIrFiles.remove(path)
            serializedIrInlineFiles.remove(path)
        }
        for (file in round.resolved) {
            val path = File(checkNotNull(file.sourceFile?.path))
            if (path !in plan.edits && simpleResults(file) == results[path]) continue
            current[path] = file
            results[path] = simpleResults(file)
        }
        view = null
    }

    fun prime(js: K2JSCompiler, args: K2JSCompilerArguments, files: List<File>, messages: MessageCollector, disposable: Disposable) {
        val result = IncrementalResultsConsumerImpl()
        val services = Services.Builder().apply { register(IncrementalResultsConsumer::class.java, result) }.build()
        val trace = object : PipelinePhase<ConfigurationPipelineArtifact, ConfigurationPipelineArtifact>("RecordLookups") {
            override fun executePhase(input: ConfigurationPipelineArtifact): ConfigurationPipelineArtifact {
                if (perFile) input.configuration.lookupTracker = initialLookups
                return input
            }
        }
        val capture = object : PipelinePhase<WebFrontendPipelineArtifact, WebFrontendPipelineArtifact>("RetainFir") {
            override fun executePhase(input: WebFrontendPipelineArtifact): WebFrontendPipelineArtifact {
                base = input
                return input
            }
        }
        val diagnostics = views.messages(messages)
        val pipeline = object : AbstractCliPipeline<K2JSCompilerArguments>() {
            override val defaultPerformanceManager = js.defaultPerformanceManager
            override fun createCompoundPhase(arguments: K2JSCompilerArguments) =
                JsConfigurationPhase then trace then views.frontend(diagnostics) then capture then
                    views.generated then WebFir2IrPipelinePhase then
                    WebKlibInliningPipelinePhase then WebKlibSerializationPipelinePhase
        }
        args.incrementalCompilation = true
        args.freeArgs = files.map { it.absolutePath }
        val code = pipeline.executeAndReturnPipeLineArtifact(args, services, diagnostics, disposable).exitCode
        check(code == ExitCode.OK && !messages.hasErrors()) { "Kotlin frontend failed: $code" }
        save(result)
        // 多平台编译按依赖顺序给出公共和平台源集。使用平台会话解析，索引须包含所有源文件。
        for (output in base.frontendOutput.outputs) for (file in output.fir) file.sourceFile?.path?.let {
            current[File(it)] = file
            if (perFile) results[File(it)] = simpleResults(file)
        }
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
    private fun bindCleanSources(session: FirSession, dirty: Set<File>, parent: FirSession, common: Boolean) {
        val source = parent.firProvider as FirProviderImpl
        val clean = view?.takeIf { it.first == dirty }?.second ?: run {
            val index = FirProviderImpl(parent, source.kotlinScopeProvider)
            for ((path,file) in current) if (path !in dirty && (!common || file.moduleData.isCommon)) index.recordFile(file)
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

    fun update(edits: List<File>, messages: MessageCollector, memory: Boolean,
               abi: SourceAbi? = null, plan: SourceAbi.Plan? = null): Round {
        val start = System.nanoTime()
        // A disk rebase has to include every in-memory change since the last archive.
        val dirty = if (memory) edits else (edits + pending).distinct()
        if (dirty.isEmpty() && plan != null && plan.removed.isNotEmpty())
            return Round(emptyList(),emptyList(),listOf(0L,0L,0L,0L),SourceLookups(),emptyList())
        // 一轮增量只有一个 FIR 会话。混合源集（含追加的调用方）和归属未知的新文件
        // 交给完整前端，避免公共源码获得 JS 可见性或丢失可选注解。
        val sourceSets = base.frontendOutput.outputs
        val common = dirty.firstOrNull()?.let { current[it]?.moduleData?.isCommon } == true
        if (sourceSets.size > 1 && dirty.any { current[it]?.moduleData?.isCommon != common })
            throw Rebuild("Mixed or unknown Kotlin source sets")
        val parent = sourceSets.singleOrNull { it.session.moduleData.isCommon == common }?.session
            ?: throw Rebuild("Ambiguous Kotlin source set")
        val result = IncrementalResultsConsumerImpl()
        val diagnostics = views.messages(messages)
        val collector = DiagnosticsCollectorImpl()
        val tracker = SourceLookups()
        val config = base.configuration.copy().apply {
            messageCollector = diagnostics
            if (perFile) lookupTracker = tracker
            diagnosticsCollector = collector
            incrementalResultsConsumer = result
            incrementalDataProvider = this@FirWorkspace
        }
        val old = parent.moduleData
        val friends = (old.friendDependencies + old).toMutableList()
        val module = FirSourceModuleData(old.name, old.dependencies, old.dependsOnDependencies, friends, old.platform, common)
        @Suppress("UNCHECKED_CAST")
        val plugins = config.extensionsStorage!![FirExtensionRegistrarAdapter] as List<FirExtensionRegistrar>
        val session = FirJsSessionFactory.createSourceSession(module, plugins, config, if (common) KmpModuleKind.NonLeafRegularModule else KmpModuleKind.SingleModule) {
            registerComponent(FirBuiltinSyntheticFunctionInterfaceProvider::class, parent.syntheticFunctionInterfacesSymbolProvider)
            useCheckers(CliOnlyLanguageVersionSettingsCheckers)
        }
        val excluded = dirty.toSet() + plan?.removed.orEmpty()
        bindCleanSources(session, excluded, parent, common)
        // Only grant internal visibility after the provider graph is built.
        // Including an older edit session as a provider would bring all its
        // previous overloads back, even for files excluded from the view.
        friends.addAll(current.filterKeys { it !in excluded }.values.map { it.moduleData }.distinct().filter { it !== old })
        val opened = System.nanoTime()
        try {
            val raw = session.buildFirViaLightTree(dirty.map(::KtIoFileSourceFile), collector, false, null)
            views.prepare(raw, current.filterKeys { it !in excluded }.values.toList())
            val output = resolveAndCheckFir(session, raw, collector)
            val outputs = listOf(output)
            outputs.runPlatformCheckers(collector)
            if (collector.hasErrors) diagnostics.collect(collector,output.fir)
            check(!collector.hasErrors) { "Kotlin resolution failed" }
            if (perFile) for (file in output.fir) {
                val path = file.sourceFile?.path?.let(::File) ?: continue
                val after = simpleResults(file)
                if (abi != null && plan != null) abi.checkResults(plan,path,after.keys)
                val before = results[path] ?: continue
                if (before == after) continue
                if (plan == null || abi == null) throw ResultChanged()
                for (name in before.keys + after.keys)
                    if (before[name] != after[name]) abi.inferredChange(plan,path,name)
            }
            if (abi != null && plan != null) {
                abi.includeUsers(plan)
                if (plan.files.size > dirty.size) return update(plan.files.toList(),messages,memory,abi,plan)
            }
            val resolved = System.nanoTime()
            val input = WebFrontendPipelineArtifact(AllModulesFrontendOutput(outputs), config, base.resolvedLibraries, false)
            val generated = views.generated.executePhase(input)
            val ir = WebFir2IrPipelinePhase.executePhase(checkNotNull(generated))
            check(!collector.hasErrors) { "Kotlin FIR2IR failed" }
            val converted = System.nanoTime()
            val lowered = WebKlibInliningPipelinePhase.executePhase(ir)
            val fragment = if (memory) {
                // 公共源集已由 FIR 完成检查。内存增量序列化跳过了完整 KLIB 写入时的可选 JVM 注解清理。
                if (common) {
                    val jvmOnly = setOf("JvmName", "JvmStatic", "JvmField", "JvmOverloads", "JvmSynthetic",
                        "JvmSuppressWildcards", "JvmWildcard", "Synchronized", "Volatile", "Transient")
                    lowered.result.irModuleFragment.acceptChildrenVoid(object : IrVisitorVoid() {
                        override fun visitElement(element: IrElement) {
                            if (element is IrMutableAnnotationContainer && element.annotations.isNotEmpty()) {
                                element.annotations = element.annotations.filterNot {
                                    val name = it.classSymbol.owner.fqNameWhenAvailable?.asString().orEmpty()
                                    name == "kotlin.concurrent.Volatile" ||
                                        name.startsWith("kotlin.jvm.") && name.removePrefix("kotlin.jvm.") in jvmOnly
                                }
                            }
                            element.acceptChildrenVoid(this)
                        }
                    })
                }
                val reporter = KtDiagnosticReporterWithImplicitIrBasedContext(collector, config.languageVersionSettings)
                val serializer = JsIrModuleSerializer(IrSerializationSettings(config), reporter, lowered.result.irBuiltIns)
                serializer.serializedIrModule(lowered.result.irModuleFragment).files.toList().also { files ->
                    check(files.map { File(it.path) }.toSet() == dirty.toSet()) { "Unexpected IR files" }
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
            return Round(dirty, fragment, stages.map { it / 1_000_000 },tracker,output.fir)
        } finally {
            FirDiagnosticsCompilerResultsReporter.reportToMessageCollector(collector, config)
        }
    }
}
