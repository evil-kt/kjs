@file:OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class,
    org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)

package dev.kjs.stdlib

import dev.kjs.backend.JsPipeline
import dev.kjs.backend.CoroutineTransforms
import org.jetbrains.kotlin.backend.common.phaser.then
import org.jetbrains.kotlin.cli.common.arguments.K2JSCompilerArguments
import org.jetbrains.kotlin.cli.common.messages.MessageRenderer
import org.jetbrains.kotlin.cli.common.messages.PrintingMessageCollector
import org.jetbrains.kotlin.cli.js.K2JSCompiler
import org.jetbrains.kotlin.cli.pipeline.*
import org.jetbrains.kotlin.cli.pipeline.web.*
import org.jetbrains.kotlin.cli.pipeline.web.js.*
import org.jetbrains.kotlin.config.Services
import org.jetbrains.kotlin.ir.backend.js.SourceMapsInfo
import org.jetbrains.kotlin.ir.backend.js.transformers.irToJs.*
import org.jetbrains.kotlin.js.config.*
import kotlin.system.exitProcess

// Only the dependency resolver sees this consumer. It owns no definitions,
// emits no code and requests every named definition of the shared runtime.
private fun runtimeLinks(headers: List<JsIrModuleHeader>): Map<JsIrModuleHeader, CrossModuleReferences> {
    val stdlib = headers.single { it.externalModuleName == "kotlin-kotlin-stdlib" }
    val imports = stdlib.nameBindings.filterKeys { it in stdlib.definitions }
    val name = "kjs-stdlib-consumer"
    check(headers.none { it.moduleName == name || it.externalModuleName == name })
    val consumer = JsIrModuleHeader(name, name, emptySet(), imports, emptySet(), null, null, null)
    val links = CrossModuleDependenciesResolver(ModuleKind.ES, headers + consumer).resolveCrossModuleDependencies()
    val exports = links.getValue(stdlib).exports
    check(exports.keys == imports.keys && exports.values.toSet().size == imports.size) {
        "Expected a distinct ESM binding for each of ${imports.size} named stdlib definitions"
    }
    return links - consumer
}

private object StdlibCodegen : PipelinePhase<JsLoweredIrPipelineArtifact, JsBackendPipelineArtifact>(
    "StdlibCodegen", setOf(PerformanceNotifications.BackendStarted), setOf(PerformanceNotifications.BackendFinished)
) {
    override fun executePhase(input: JsLoweredIrPipelineArtifact): JsBackendPipelineArtifact {
        val config = input.configuration.artifactConfigurations.single()
        check(config.moduleKind == ModuleKind.ES && config.granularity == JsGenerationGranularity.PER_MODULE &&
            !config.production && !config.minimizedMemberNames) { "Expected unminified per-module ESM without DCE" }
        // Generate fragments for all files together. Kotlin performs static
        // member lowering once here, before invoking the individual generators.
        val transformer = IrModuleToJsTransformer(input.context, input.moduleFragmentToUniqueName)
        val names = ModuleFragmentToExternalName(input.moduleFragmentToUniqueName)
        val files = input.allModules.flatMap { it.files }
        val generators = transformer.makeIrFragmentsGenerators(files, input.allModules, config.granularity)
        check(generators.size == files.size)
        val main = input.allModules.last()
        val next = generators.iterator()
        val modules = input.allModules.map { module ->
            val parts = module.files.flatMap {
                val generated = next.next().invoke()
                listOfNotNull(generated.mainFragment, generated.exportFragment)
            }
            JsIrModule(module.safeName, names.getExternalNameFor(module), parts, null,
                if (module === main) null else main.safeName)
        }

        val headers = modules.map { it.makeModuleHeader() }
        val links = runtimeLinks(headers)
        val sourceMaps = SourceMapsInfo.from(input.configuration)
        fun emit(index: Int) = modules[index].let { module ->
            val entry = index == modules.lastIndex
            val name = module.externalModuleName
            val output = if (entry) config else config.copy(moduleName = name, outputName = name)
            val refs = links.getValue(headers[index])
            refs.initJsImportsForModule(module)
            generateSingleWrappedModuleBody(output, module.fragments, sourceMaps, entry, refs, false)
        }
        val entry = emit(modules.lastIndex)
        entry.dependencies = (0 until modules.lastIndex).map(::emit)
        return JsBackendPipelineArtifact(CompilerResult(listOf(entry)), input.configuration)
    }
}

fun main(argv: Array<String>) {
    val compiler = K2JSCompiler()
    val args = compiler.createArguments()
    compiler.parseArguments(argv, args)
    val pipeline = object : AbstractCliPipeline<K2JSCompilerArguments>() {
        override val defaultPerformanceManager = compiler.defaultPerformanceManager
        override fun createCompoundPhase(arguments: K2JSCompilerArguments) =
            JsConfigurationPhase then JsIrLoadingPipelinePhase then JsPipeline(CoroutineTransforms,"stdlib") then
                StdlibCodegen then JsWriteOutputsPipelinePhase
    }
    val messages = PrintingMessageCollector(System.err, MessageRenderer.PLAIN_RELATIVE_PATHS, args.verbose)
    exitProcess(pipeline.execute(args, Services.EMPTY, messages).code)
}
