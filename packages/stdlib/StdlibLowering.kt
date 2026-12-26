package dev.kjs.stdlib

import dev.kjs.backend.*
import org.jetbrains.kotlin.ir.backend.js.JsIrBackendContext
import org.jetbrains.kotlin.ir.declarations.IrFile
import org.jetbrains.kotlin.ir.visitors.transformChildrenVoid

internal object StdlibLowering : JsTransforms {
    override fun afterSuspendBridges(context: JsIrBackendContext, file: IrFile) = lowerInvocations(context,file)
    override fun beforeJs(context: JsIrBackendContext, file: IrFile) = file.transformChildrenVoid(RuntimeCalls(context))
}
