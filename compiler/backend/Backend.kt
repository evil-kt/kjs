package dev.kjs.backend

import java.util.ServiceLoader
import org.jetbrains.kotlin.ir.backend.js.JsIrBackendContext
import org.jetbrains.kotlin.ir.backend.js.ic.IrCompilerICInterface
import org.jetbrains.kotlin.ir.backend.js.transformers.irToJs.JsIrProgramFragments
import org.jetbrains.kotlin.ir.declarations.IrModuleFragment
import org.jetbrains.kotlin.js.config.JsGenerationGranularity

// The runner is cached independently and also supports the legacy linker.
interface Backend {
    fun compiler(module: IrModuleFragment, context: JsIrBackendContext,
                 granularity: JsGenerationGranularity, mode: String): IrCompilerICInterface<JsIrProgramFragments>
    companion object {
        val active: Backend? by lazy {
            if (System.getProperty("kjs.backendDriver")=="true") ServiceLoader.load(Backend::class.java).single() else null
        }
    }
}
