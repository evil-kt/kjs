@file:OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class,
    org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)
package dev.kjs.backend

import org.jetbrains.kotlin.backend.common.phaser.then
import org.jetbrains.kotlin.cli.common.arguments.K2JSCompilerArguments
import org.jetbrains.kotlin.cli.common.messages.MessageRenderer
import org.jetbrains.kotlin.cli.common.messages.PrintingMessageCollector
import org.jetbrains.kotlin.cli.js.K2JSCompiler
import org.jetbrains.kotlin.cli.pipeline.*
import org.jetbrains.kotlin.cli.pipeline.web.*
import org.jetbrains.kotlin.cli.pipeline.web.js.*
import org.jetbrains.kotlin.config.Services
import org.jetbrains.kotlin.ir.backend.js.*
import org.jetbrains.kotlin.ir.declarations.IrFile
import org.jetbrains.kotlin.ir.util.getAnnotation
import org.jetbrains.kotlin.ir.util.hasAnnotation
import org.jetbrains.kotlin.ir.visitors.transformChildrenVoid
import org.jetbrains.kotlin.name.FqName
import kotlin.system.exitProcess

internal object Application : JsTransforms {
    private val entry = checkNotNull(System.getProperty("kjs.linkModule"))
    private val stock = System.getenv("KJS_STOCK_COMPILER")=="1"
    private val automatic = FqName("dev.kjs.JsModuleExport")
    private val jsExport = FqName("kotlin.js.JsExport")

    // Public suspend exports use the same JS result convention as stdlib.
    // The compatibility linker still does this during JS code generation.
    override fun beforeJs(context: JsIrBackendContext, file: IrFile) {
        if (stock) file.transformChildrenVoid(RuntimeCalls(context))
    }

    // Strip only the paired, compiler-generated export on dependency roots.
    // Explicit class, member and file exports keep their Kotlin semantics.
    override fun beforeExports(context: JsIrBackendContext, file: IrFile) {
        if (file.module.name.asString().removeSurrounding("<",">") == entry) return
        for (declaration in file.declarations) {
            if (!declaration.hasAnnotation(automatic)) continue
            val annotation = declaration.getAnnotation(jsExport) ?: continue
            declaration.annotations = declaration.annotations - annotation
        }
    }
}

fun main(argv: Array<String>) {
    val compiler = K2JSCompiler()
    val args = compiler.createArguments()
    compiler.parseArguments(argv,args)
    val pipeline = object : AbstractCliPipeline<K2JSCompilerArguments>() {
        override val defaultPerformanceManager = compiler.defaultPerformanceManager
        override fun createCompoundPhase(arguments: K2JSCompilerArguments) =
            JsConfigurationPhase then JsIrLoadingPipelinePhase then JsPipeline(Application,"cold") then
                JsCodegenPipelinePhase then writeOutputs
    }
    val messages = PrintingMessageCollector(System.err,MessageRenderer.PLAIN_RELATIVE_PATHS,args.verbose)
    exitProcess(pipeline.execute(args,Services.EMPTY,messages).code)
}
