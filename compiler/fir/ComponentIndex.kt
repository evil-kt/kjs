@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)

package dev.kjs.query

import java.io.File
import org.jetbrains.kotlin.backend.common.lower.DeclarationIrBuilder
import org.jetbrains.kotlin.backend.common.extensions.IrGenerationExtension
import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.ir.IrElement
import org.jetbrains.kotlin.ir.builders.irCall
import org.jetbrains.kotlin.ir.builders.irString
import org.jetbrains.kotlin.ir.declarations.IrClass
import org.jetbrains.kotlin.ir.declarations.IrModuleFragment
import org.jetbrains.kotlin.ir.expressions.IrCall
import org.jetbrains.kotlin.ir.expressions.IrConst
import org.jetbrains.kotlin.ir.util.fqNameWhenAvailable
import org.jetbrains.kotlin.ir.util.hasAnnotation
import org.jetbrains.kotlin.ir.visitors.IrVisitorVoid
import org.jetbrains.kotlin.ir.visitors.acceptChildrenVoid
import org.jetbrains.kotlin.name.CallableId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.name.Name

// Let the compiler identify declarations, including aliased annotations and
// multiple components sharing a .kt file. Only the dev CLI supplies the path.
internal class ComponentIndex(private val output: File) : IrGenerationExtension {
    override fun generate(moduleFragment: IrModuleFragment, pluginContext: IrPluginContext) {
        val component = FqName(System.getProperty("kjs.componentAnnotation") ?: return)
        val literalPrefix = System.getProperty("kjs.literalPackage")?.let { "$it." }
        val slots = System.getProperty("kjs.textSlots")?.let { File(it) }
        val lookup = slots?.let {
            pluginContext.referenceFunctions(CallableId(FqName("dev.kjs.hmr"), Name.identifier("kjsText"))).singleOrNull()
        }
        val literals = mutableListOf<String>()
        output.bufferedWriter().use { writer ->
            for (file in moduleFragment.files) {
                val source by lazy { File(file.fileEntry.name).readText().replace("\r\n", "\n").replace('\r', '\n') }
                for (declaration in file.declarations) {
                    if (declaration !is IrClass || !declaration.hasAnnotation(component)) continue
                    val name = declaration.fqNameWhenAvailable?.asString() ?: continue
                    writer.appendLine(listOf(name, declaration.startOffset, declaration.endOffset,
                        file.fileEntry.name).joinToString("\t"))
                    if (lookup == null || literalPrefix == null) continue
                    // Only direct, plain String arguments to calls in the adapter's package.
                    // Never lift a TS call, escaped string, template or folded expression.
                    declaration.acceptChildrenVoid(object : IrVisitorVoid() {
                        override fun visitElement(element: IrElement) = element.acceptChildrenVoid(this)
                        override fun visitCall(expression: IrCall) {
                            expression.acceptChildrenVoid(this)
                            val target = expression.symbol.owner.fqNameWhenAvailable?.asString() ?: return
                            if (!target.startsWith(literalPrefix)) return
                            for (i in expression.arguments.indices) {
                                val value = expression.arguments[i] as? IrConst ?: continue
                                val text = value.value as? String ?: continue
                                val start = value.startOffset
                                val end = value.endOffset
                                if (start < 0 || end > source.length || end - start != text.length + 2 ||
                                    source.substring(start, end) != "\"$text\"" ||
                                    text.any { it == '$' || it == '\\' || it == '"' || it < ' ' }) continue
                                val id = "$name@$start"
                                val builder = DeclarationIrBuilder(pluginContext, declaration.symbol, start, end)
                                expression.arguments[i] = builder.irCall(lookup).apply {
                                    arguments[0] = builder.irString(id)
                                    arguments[1] = value
                                }
                                literals.add(listOf(id, start, end, file.fileEntry.name).joinToString("\t"))
                            }
                        }
                    })
                }
            }
        }
        slots?.writeText(literals.joinToString("\n"))
    }
}
