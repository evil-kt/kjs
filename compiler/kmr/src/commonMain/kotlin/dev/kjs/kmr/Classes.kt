package dev.kjs.kmr

import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.descriptors.Modality
import org.jetbrains.kotlin.descriptors.Visibilities
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.types.classOrNull

internal fun IrSimpleFunction.implementation(): IrSimpleFunction {
    if (!isFakeOverride) return this
    val bases = overriddenSymbols.map { it.owner.implementation() }
    return bases.firstOrNull { it.modality != Modality.ABSTRACT } ?: bases.firstOrNull() ?: this
}

internal fun Emitter.slot(fn: IrSimpleFunction): String {
    if (fn.id == "equals" && fn.parameters.size == 2) return "__equals"
    if (fn.id == "hashCode" && fn.parameters.size == 1) return "__hash"
    if (fn.id == "toString" && fn.parameters.size == 1) return "toString"
    if (syntaxOwner(qualified(fn.parent))) return syntaxSlot(fn.id)
    return fn.overriddenSymbols.firstOrNull()?.let { slot(it.owner) } ?: name(fn)
}

private fun IrClass.base() = superTypes.mapNotNull { it.classOrNull?.owner }.firstOrNull {
    it.kind == ClassKind.CLASS && qualified(it) !in setOf("kotlin.Any", "kotlin.Enum")
}

internal class Classes(private val out: Emitter) {
    private val owners = linkedMapOf<IrClass, IrFile>()
    private val seen = mutableSetOf<IrClass>()

    fun index(c: IrClass) {
        if (c.isExternal) return
        owners[c] = out.file
        c.declarations.filterIsInstance<IrClass>().forEach(::index)
    }

    fun emit() = owners.keys.forEach(::emitClass)

    private fun emitClass(c: IrClass) {
        if (!seen.add(c)) return
        val base = c.base()
        if (base != null && base in owners) emitClass(base)
        val interfaces = c.superTypes.mapNotNull { it.classOrNull?.owner }.filter { it.kind == ClassKind.INTERFACE && it in owners }
        interfaces.forEach(::emitClass)
        out.file = owners.getValue(c)
        val name = out.name(c)
        val members = mutableListOf<String>()
        val copies = linkedMapOf<String, String>()
        val aliases = mutableSetOf<String>()
        val parent = when {
            base == null -> ""
            base in owners || base.inSource() -> " extends ${out.name(base)}"
            qualified(base) == "kotlin.collections.AbstractMap" -> " extends __AbstractMap"
            qualified(base) == "kotlin.collections.AbstractList" -> " extends __AbstractList"
            syntaxOwner(qualified(base)) -> " extends " +
                (out.syntaxClass(qualified(base)) ?: out.fail(c, "Unknown syntax base ${qualified(base)}"))
            qualified(base) in errorClasses -> " extends Error"
            else -> out.fail(c, "Base class ${qualified(base)}")
        }
        if (c.kind == ClassKind.INTERFACE) {
            members += "static [Symbol.hasInstance](value) { return value != null && value[__$name] === true; }"
            out.declare("const __$name = Symbol();")
        }
        val iterable = c.superTypes.mapNotNull { it.classOrNull?.owner }.any {
            qualified(it) in setOf("kotlin.collections.Iterable", "kotlin.collections.Collection",
                "kotlin.collections.List", "kotlin.collections.MutableList", "kotlin.collections.Set")
        }
        if (c.superTypes.any { it.className() in setOf("kotlin.collections.List","kotlin.collections.MutableList") }) {
            members += "get __kotlinList() { return true; }"
            val field = c.declarations.filterIsInstance<IrField>().firstOrNull {
                it.initializer?.expression?.type?.className() in setOf("kotlin.collections.List", "kotlin.collections.MutableList")
            }
            if (field != null) members += "get __delegateList() { return this.${out.name(field)}; }"
        }
        if (iterable && c.kind != ClassKind.INTERFACE)
            members += "*[Symbol.iterator]() { const it = this.iterator(); while (it.hasNext()) yield it.next(); }"
        fun method(fn: IrSimpleFunction) {
            if (fn.origin == IrDeclarationOrigin.ENUM_CLASS_SPECIAL_MEMBER || fn.isExternal) return
            val key = out.slot(fn)
            if (fn.isFakeOverride) {
                val impl = fn.implementation()
                val owner = impl.parent as? IrClass
                if (owner?.kind == ClassKind.INTERFACE && impl.body != null)
                    copies[key] = "${out.name(owner)}.prototype.${out.slot(impl)}"
                return
            }
            if (fn.body == null && fn.modality == Modality.ABSTRACT) return
            members += key + Body(out, fn).function()
            // An abstract override can join slots from several interfaces.
            // Implement all inherited slots at the first concrete declaration.
            val visited = mutableSetOf<IrSimpleFunction>()
            fun inheritSlots(current: IrSimpleFunction) {
                if (!visited.add(current)) return
                for (symbol in current.overriddenSymbols) {
                    val baseKey = out.slot(symbol.owner)
                    if (baseKey != key) copies[baseKey] = "$name.prototype.$key"
                    inheritSlots(symbol.owner)
                }
            }
            inheritSlots(fn)
        }
        if (c.declarations.any { it is IrConstructor } && c.declarations.none { it is IrConstructor && it.isPrimary }) {
            members += "constructor(...args) { if (args[0] === __secondary) return args[1].apply(new.target,args[2]); }"
        }
        val public = c.declarations.filterIsInstance<IrSimpleFunction>()
            .filter { it.visibility == Visibilities.Public && !it.name.isSpecial }.groupBy { it.id }
        for (d in c.declarations) when (d) {
            is IrConstructor -> {
                val label = if (d.isPrimary) "constructor" else "static " + out.name(d)
                members += label + Body(out, d).function()
            }
            is IrSimpleFunction -> {
                method(d)
                if (public[d.id]?.size == 1 && d.body != null && d.origin != IrDeclarationOrigin.ENUM_CLASS_SPECIAL_MEMBER && d.id != "constructor" && d.id != out.slot(d)) {
                    members += "[${quote(d.id)}](...a) { return this.${out.slot(d)}(...a); }"
                }
            }
            is IrProperty -> {
                d.getter?.let(::method)
                d.setter?.let(::method)
                if (d.visibility != Visibilities.Public || d.origin == IrDeclarationOrigin.ENUM_CLASS_SPECIAL_MEMBER) continue
                if (c.kind == ClassKind.ENUM_CLASS && d.isFakeOverride && d.id in setOf("name", "ordinal")) continue
                if (!aliases.add(d.id) || d.id == "constructor") continue
                d.getter?.takeIf { it.parameters.size == 1 }?.let {
                    members += "get [${quote(d.id)}]() { return this.${out.slot(it)}(); }"
                }
                d.setter?.takeIf { it.parameters.size == 2 && it.visibility == Visibilities.Public }?.let {
                    members += "set [${quote(d.id)}](v) { this.${out.slot(it)}(v); }"
                }
            }
            is IrField, is IrClass, is IrAnonymousInitializer, is IrEnumEntry, is IrTypeAlias -> Unit
            else -> out.fail(d, "Member ${d.toString()}")
        }
        out.declare("class $name$parent " + block(members))
        if (!c.name.isSpecial) {
            out.declare("Object.defineProperty($name, '__kotlinName', {value:${quote(qualified(c))}});")
        }
        for ((key, impl) in copies) out.declare("$name.prototype.$key = $impl;")
        val tags = mutableSetOf<IrClass>()
        fun tag(i: IrClass) {
            if (!tags.add(i) || i !in owners) return
            out.declare("$name.prototype[__${out.name(i)}] = true;")
            i.superTypes.mapNotNull { it.classOrNull?.owner }.filter { it.kind == ClassKind.INTERFACE }.forEach(::tag)
        }
        if (c.kind == ClassKind.INTERFACE) tag(c)
        interfaces.forEach(::tag)
        if (c.kind == ClassKind.ENUM_CLASS) {
            val entries = c.declarations.filterIsInstance<IrEnumEntry>()
            for ((ordinal, entry) in entries.withIndex()) {
                val init = entry.initializerExpression?.expression as? IrEnumConstructorCall ?: out.fail(entry, "Enum constructor")
                val key = quote(entry.id)
                val args = Body(out, null).arguments(init) + listOf(key, ordinal.toString())
                out.initialize("$name[$key] = new $name(${args.joinToString()});")
            }
            out.initialize("$name.entries = Object.freeze([" + entries.joinToString { "$name[${quote(it.id)}]" } + "]);")
            if (c.declarations.filterIsInstance<IrSimpleFunction>().none {
                    it.id == "toString" && it.parameters.size == 1 && !it.isFakeOverride && it.body != null
                }) out.declare("$name.prototype.toString = function() { return this.name; };")
            out.declare("$name.values = () => $name.entries.slice();")
            out.declare("$name.valueOf = key => __notNull($name.entries.find(e => e.name === key));")
        }
        val value = if (c.kind == ClassKind.OBJECT) {
            out.declare("let ${name}_instance;\nfunction ${name}_get() { " +
                "try { return ${name}_instance ??= new $name(); } " +
                "catch (e) { ${name}_instance = undefined; throw e; } }")
            "${name}_get()"
        } else name
        if (c.parent is IrClass) {
            val host = out.name(c.parent)
            out.initialize("Object.defineProperty($host, ${quote(c.id)}, {get: () => $value});")
        } else if (c.kind == ClassKind.OBJECT && c.visibility == Visibilities.Public) {
            out.initialize("const ${name}_export = $value;")
            out.export(c, "${name}_export")
        } else out.export(c, name)
    }
}

internal val errorClasses = setOf("kotlin.Exception", "kotlin.Throwable", "kotlin.IllegalStateException",
    "kotlin.RuntimeException", "kotlin.NumberFormatException", "kotlin.Error", "kotlin.AssertionError", "kotlin.IndexOutOfBoundsException", "kotlin.IllegalArgumentException", "kotlin.NoSuchElementException")

internal fun Body.initialize(c: IrClass, secondary: Boolean): String {
    val receiver = if (secondary) out.name(c.thisReceiver!!) else "this"
    val init = mutableListOf<String>()
    // Lambdas in initializers can read earlier properties through the object's
    // global accessor. Publish the receiver after super, before those reads.
    if (c.kind == ClassKind.OBJECT) init.add("${out.name(c)}_instance = this;")
    if (c.isInner) {
        val outer = c.parent as IrClass
        init.add("const ${out.name(outer.thisReceiver!!)} = this.__outer;")
    }
    if (!secondary) c.thisReceiver?.let { init.add("const ${out.name(it)} = this;") }
    for (member in c.declarations) when (member) {
        is IrProperty -> member.backingField?.let { field ->
            field.initializer?.let { init.add("$receiver.${out.name(field)} = ${expression(it.expression)};") }
        }
        is IrField -> {
            val value = member.initializer ?: out.fail(member, "Missing delegate initializer")
            init.add("$receiver.${out.name(member)} = ${expression(value.expression)};")
        }
        is IrAnonymousInitializer -> member.body.statements.forEach { init.add(statement(it)) }
        else -> Unit
    }
    return init.joinToString("\n")
}

internal fun Body.delegate(e: IrDelegatingConstructorCall): String {
    val base = qualified(e.symbol.owner.parent)
    if (base == "kotlin.Any") return ""
    val ctor = e.symbol.owner
    if (!ctor.isPrimary && ctor.inSource()) {
        val owner = ctor.parent as IrClass
        return "super(__secondary, ${out.name(owner)}.${out.name(ctor)}, [${arguments(e).joinToString()}]);"
    }
    return arguments(e).joinToString(", ", "super(", ");")
}

internal fun Body.field(e: IrFieldAccessExpression): String {
    val key = out.name(e.symbol.owner)
    val access = e.receiver?.let { "(${expression(it)}).$key" } ?: key
    if (e is IrGetField) {
        val property = e.symbol.owner.correspondingPropertySymbol?.owner
        if (property != null && property.isLateinit)
            return "__lateinit($access, ${quote(property.id)})"
    }
    return access
}

internal fun Body.singleton(e: IrGetObjectValue): String {
    val c = e.symbol.owner
    return when {
        qualified(c) == "kotlin.Unit" -> "undefined"
        qualified(c) == "kotlin.properties.Delegates" -> "__delegates"
        c.isExternal && c.inSource() -> out.external(c)
        c.inSource() -> "${out.name(c)}_get()"
        syntaxOwner(qualified(c)) -> "${out.syntaxApi()}.singleton(${quote(c.id)})"
        c.parent is IrClass -> out.libraryConstant(c.parent as IrClass, c.id)
        else -> out.fail(e, "External object ${qualified(c)}")
    }
}

internal fun Body.construct(e: IrConstructorCall): String {
    val c = e.symbol.owner.parent as IrClass
    val args = arguments(e).joinToString()
    if (c.inSource() && !e.symbol.owner.isPrimary)
        return "${out.name(c)}.${out.name(e.symbol.owner)}($args)"
    if (c.isExternal && c.inSource()) return "new (${out.external(c)})($args)"
    if (c.inSource()) return "new ${out.name(c)}($args)"
    out.syntaxClass(qualified(c))?.let { return "new $it($args)" }
    return when (val name = qualified(c)) {
        in errorClasses -> "new Error($args)"
        "kotlin.Pair", "kotlin.Triple" -> "[$args]"
        "kotlin.ByteArray", "kotlin.IntArray", "kotlin.ShortArray", "kotlin.LongArray",
        "kotlin.FloatArray", "kotlin.DoubleArray", "kotlin.BooleanArray", "kotlin.CharArray" ->
            "__primitive(${quote(name)}, $args)"
        "kotlin.Array" -> "__array($args)"
        "kotlin.text.Regex" -> "__regex($args)"
        "kotlin.text.StringBuilder" -> "__stringBuilder($args)"
        "kotlin.collections.ArrayList", "kotlin.collections.ArrayDeque" ->
            if (args.isEmpty()) "[]" else "((arg) => typeof arg === 'number' ? [] : Array.from(arg))($args)"
        "kotlin.collections.LinkedHashSet", "kotlin.collections.HashSet" -> "new __Set($args)"
        "kotlin.collections.LinkedHashMap", "kotlin.collections.HashMap" -> "new __Map($args)"
        else -> out.fail(e, "Unlinked constructor $name")
    }
}
