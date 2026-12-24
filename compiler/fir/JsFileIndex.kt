@file:OptIn(org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)
package dev.kjs.query

import java.io.File
import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar
import org.jetbrains.kotlin.config.CompilerConfiguration
import org.jetbrains.kotlin.ir.backend.js.transformers.irToJs.ModuleFragmentToExternalName
import org.jetbrains.kotlin.ir.declarations.IrModuleFragment

// Only the CLI includes the Kotlin/JS backend.
class JsFileRegistrar : CompilerPluginRegistrar() {
    override val pluginId = "dev.kjs.files"
    override val supportsK2 = true
    override fun ExtensionStorage.registerExtensions(configuration: CompilerConfiguration) {
        System.getProperty("kjs.fileIndex")?.let {
            IrGenerationExtension.registerExtension(JsFileIndex(File(it)))
        }
    }
}

// Non-IC links don't have a JsPerFileCache. Use the linker's naming rules,
// including the Kotlin package and @file:JsFileName, in the private staging dir.
internal class JsFileIndex(private val output: File) : IrGenerationExtension {
    override fun generate(moduleFragment: IrModuleFragment, pluginContext: IrPluginContext) {
        val names = ModuleFragmentToExternalName(emptyMap())
        output.bufferedWriter().use { writer ->
            for (file in moduleFragment.files) {
                writer.appendLine(file.fileEntry.name + "\t" + names.getExternalNameFor(file) + ".mjs")
            }
        }
    }
}
