@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)
package dev.kjs.query

import org.jetbrains.kotlin.backend.common.extensions.IrPluginContext
import org.jetbrains.kotlin.backend.common.lower.DeclarationIrBuilder
import org.jetbrains.kotlin.descriptors.DescriptorVisibilities
import org.jetbrains.kotlin.ir.builders.*
import org.jetbrains.kotlin.ir.builders.declarations.*
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.types.IrType
import org.jetbrains.kotlin.name.ClassId
import org.jetbrains.kotlin.name.FqName
import org.jetbrains.kotlin.name.Name

// Kotlin inlines @JsFun via its JS AST and remaps the argument expressions.
// Keep user values in IR and use each parameter once, in evaluation order.
internal class ObjectLiterals(private val context: IrPluginContext, private val dynamic: IrType) {
    private val jsFun by lazy { context.referenceConstructors(ClassId.topLevel(FqName("kotlin.JsFun"))).singleOrNull() }
    private val templates = mutableMapOf<IrFile, MutableMap<List<String>, IrSimpleFunction>>()

    // Encode UTF-16 code units, including quotes, line breaks and lone
    // surrogates. A key must never become executable JS syntax.
    private fun quote(key: String) = buildString {
        append("'")
        for (ch in key) append("\\u").append(ch.code.toString(16).padStart(4,'0'))
        append("'")
    }

    fun lower(file: IrFile, builder: DeclarationIrBuilder, result: IrType, items: IrVararg): IrExpression? {
        val annotation = jsFun ?: return null
        val keys = List(items.elements.size/2) { (items.elements[2*it] as IrConst).value as String }
        // A second __proto__ setter is invalid syntax. The data helper
        // creates an own property safely on an already null prototype.
        if ("__proto__" in keys) return null
        val functions = templates.getOrPut(file) { mutableMapOf() }
        val target = functions.getOrPut(keys) {
            val params = keys.indices.map { "p$it" }
            val fields = keys.mapIndexed { i,key -> quote(key) + ": " + params[i] }
            val template = "function("+params.joinToString()+"){ return {"+
                (listOf("__proto__: null")+fields).joinToString()+"}; }"
            val unique = generateSequence("__kjsObject"+functions.size) { it+"_" }.map(Name::identifier).first { name ->
                file.declarations.none { it is IrDeclarationWithName && it.name==name }
            }
            context.irFactory.buildFun {
                name = unique
                visibility = DescriptorVisibilities.PRIVATE
                returnType = result
                isExternal = true
            }.apply {
                parent = file
                for (param in params) addValueParameter(param,dynamic)
                annotations += builder.irAnnotation(annotation).apply { arguments[0]=builder.irString(template) }
            }
        }
        return builder.irCall(target.symbol).apply {
            for (i in keys.indices) arguments[i] = items.elements[2*i+1] as IrExpression
        }
    }

    // Appending during the IR traversal can revisit generated declarations.
    fun finish() {
        for ((file,functions) in templates) file.declarations.addAll(functions.values)
    }
}
