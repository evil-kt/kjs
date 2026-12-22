@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class)

package dev.kjs.reflection.compiler

import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.symbols.IrClassSymbol
import org.jetbrains.kotlin.ir.symbols.IrTypeParameterSymbol
import org.jetbrains.kotlin.ir.types.*
import org.jetbrains.kotlin.ir.util.*

// The schema stores type uses and type declarations separately. A bound such
// as Comparable<T> ends at a parameter reference instead of recursing.
internal typealias Fields = Map<String,Any?>

private fun annotationValue(v: IrExpression?): Any? = when(v) {
    null -> mapOf("kind" to "default")
    is IrConst -> when (val c = v.value) {
        is Long -> mapOf("kind" to "long", "value" to c.toString())
        is Char -> c.toString()
        is Float -> if (c.isFinite()) c else c.toString()
        is Double -> if (c.isFinite()) c else c.toString()
        else -> c
    }
    is IrGetEnumValue -> mapOf("kind" to "enum","constant" to v.symbol.owner.fqNameWhenAvailable?.asString())
    is IrClassReference -> mapOf("kind" to "class","type" to describeType(v.classType))
    is IrConstructorCall -> annotation(v)
    is IrVararg -> v.elements.map { annotationValue(it as? IrExpression) }
    else -> mapOf("kind" to "unevaluated")
}

private fun annotation(call: IrConstructorCall): Fields {
    val constructor = call.symbol.owner
    val args = constructor.parameters.mapIndexed { i,p ->
        mapOf("name" to p.name.asString(),"value" to annotationValue(call.arguments[i]))
    }
    return mapOf("annotation" to constructor.parentAsClass.fqNameWhenAvailable?.asString(), "arguments" to args)
}

internal fun annotations(owner: IrAnnotationContainer?) = owner?.annotations.orEmpty().map(::annotation)

private fun IrSimpleType.symbolName() = when (val symbol = classifier) {
    is IrClassSymbol -> symbol.owner.fqNameWhenAvailable?.asString() ?: symbol.owner.name.asString()
    is IrTypeParameterSymbol -> symbol.owner.name.asString()
    else -> "<unknown>"
}
internal fun display(t: IrType): String {
    if (t !is IrSimpleType) return if (t is IrDynamicType) "dynamic" else "<unknown>"
    val args = if (t.arguments.isEmpty()) "" else t.arguments.joinToString(",", "<", ">") {
        if(it is IrTypeProjection) (if(it.variance.label.isEmpty()) "" else it.variance.label + " ") + display(it.type)
        else "*"
    }
    return t.symbolName() + args + if (t.nullability == SimpleTypeNullability.MARKED_NULLABLE) "?" else ""
}

internal fun describeType(t: IrType): Fields {
    if (t !is IrSimpleType) return mapOf("kind" to display(t))
    val parameter = (t.classifier as? IrTypeParameterSymbol)?.owner
    val data = linkedMapOf<String,Any?>(
        "kind" to if (parameter != null) "parameter" else "class",
        "name" to t.symbolName(),
        "nullable" to (t.nullability == SimpleTypeNullability.MARKED_NULLABLE)
    )
    if (parameter != null) {
        data["index"] = parameter.index
        data["scope"] = if (parameter.parent is IrClass) "class" else "function"
        if (t.nullability == SimpleTypeNullability.DEFINITELY_NOT_NULL) data["definitelyNotNull"] = true
    }
    if (t.arguments.isNotEmpty()) data["arguments"] = t.arguments.map {
        if (it is IrTypeProjection)
            mapOf("variance" to it.variance.label.ifEmpty { "invariant" }, "type" to describeType(it.type))
        else mapOf("variance" to "star")
    }
    if (t.annotations.isNotEmpty()) data["annotations"] = annotations(t)
    return data
}

internal fun describeParameters(ps: List<IrTypeParameter>) = ps.map {
    mapOf("name" to it.name.asString(), "index" to it.index,
        "variance" to it.variance.label.ifEmpty { "invariant" }, "reified" to it.isReified,
        "bounds" to it.superTypes.map(::describeType))
}

internal fun IrFunction.values() = parameters.filter { it.kind == IrParameterKind.Regular }

internal fun signature(fn: IrFunction): String {
    val name = if (fn is IrConstructor) "<init>" else fn.name.asString()
    return name + fn.values().joinToString(",","(",")") { display(it.type) }
}

internal fun describeFunction(fn: IrFunction): Fields {
    val data = linkedMapOf<String,Any?>(
        "name" to fn.name.asString(),
        "key" to signature(fn),
        "visibility" to fn.visibility.name,
        "origin" to fn.origin.name,
        "annotations" to annotations(fn),
        "parameters" to fn.values().map { p ->
            val record = linkedMapOf("name" to p.name.asString(), "type" to describeType(p.type),
                "optional" to (p.defaultValue != null), "annotations" to annotations(p))
            p.varargElementType?.let { record["varargElement"] = describeType(it) }
            record
        }
    )
    if (fn is IrConstructor) data["primary"] = fn.isPrimary
    if (fn is IrSimpleFunction) {
        data["modality"] = fn.modality.name
        data["typeParameters"] = describeParameters(fn.typeParameters)
        data["returns"] = describeType(fn.returnType)
        data["suspend"] = fn.isSuspend
        data["operator"] = fn.isOperator
        data["inline"] = fn.isInline
        data["overrides"] = fn.overriddenSymbols.mapNotNull { it.owner.fqNameWhenAvailable?.asString() }
        fn.parameters.firstOrNull { it.kind == IrParameterKind.ExtensionReceiver }?.let {
            data["extensionReceiver"] = describeType(it.type)
        }
    }
    return data
}

internal fun describeProperty(property: IrProperty): Fields {
    val type = property.getter?.returnType ?: property.backingField?.type
    return mapOf(
        "name" to property.name.asString(), "visibility" to property.visibility.name,
        "type" to type?.let(::describeType), "mutable" to property.isVar, "lateinit" to property.isLateinit,
        "delegated" to property.isDelegated, "const" to property.isConst,
        "annotations" to annotations(property), "fieldAnnotations" to annotations(property.backingField),
        "getterAnnotations" to annotations(property.getter), "setterAnnotations" to annotations(property.setter),
        "getterVisibility" to property.getter?.visibility?.name,
        "setterVisibility" to property.setter?.visibility?.name
    )
}

// Escape by UTF-16 code unit. No user string is interpolated into JS source.
internal fun encode(value: Any?): String = when(value) {
    null -> "null"
    is Boolean, is Number -> value.toString()
    is String -> buildString {
        append('"')
        for (c in value) when {
            c == '"' || c == '\\' -> append('\\').append(c)
            c.code < 32 || c.isSurrogate() -> append("\\u").append(c.code.toString(16).padStart(4,'0'))
            else -> append(c)
        }
        append('"')
    }
    is Map<*,*> -> value.entries.joinToString(",","{","}") { encode(it.key)+":"+encode(it.value) }
    is Iterable<*> -> value.joinToString(",","[","]") { encode(it) }
    else -> error("Unsupported metadata value: $value")
}
