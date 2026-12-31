package dev.kjs.kmr

import org.jetbrains.kotlin.descriptors.ClassKind
import org.jetbrains.kotlin.ir.IrStatement
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.*
import org.jetbrains.kotlin.ir.types.*
import org.jetbrains.kotlin.ir.types.isMarkedNullable

/** Keep Kotlin return targets distinct from JS expression wrappers. A return
 * crossing a lambda or an expression block carries the current invocation's token. */
internal class Body(val out: Emitter, private val fn: IrFunction?, private val parent: Body? = null, val generator: Boolean = false) {
    private var wrappers = 0
    private var token: String? = null
    private val loops = mutableMapOf<IrLoop, Int>()
    private val wrappedJumps = mutableSetOf<IrLoop>()
    private fun id(x: Any) = out.name(x)

    private fun target(which: IrFunction): Body =
        if (which === fn) this else parent?.target(which) ?: out.fail(which, "Return outside function")

    private fun jumpToken(): String = token ?: out.fresh("return").also { token = it }

    // Resolve a default at its declaration site, then bind its receiver and
    // earlier arguments to the values of this particular override.
    private fun inheritedDefault(fn: IrSimpleFunction, index: Int, current: IrSimpleFunction): String? {
        for (symbol in fn.overriddenSymbols) {
            val base = symbol.owner
            if (!base.inSource()) continue
            val value = base.parameters.getOrNull(index)?.defaultValue
            if (value != null) {
                val names = base.parameters.take(index).joinToString { id(it) }
                val values = current.parameters.take(index).joinToString { id(it) }
                return "(($names) => (${expression(value.expression)}))($values)"
            }
            val inherited = inheritedDefault(base, index, current)
            if (inherited != null) return inherited
        }
        return null
    }

    fun function(): String {
        val function = requireNotNull(fn)
        if (function is IrSimpleFunction && function.isSuspend && !generator) out.fail(function, "Suspend function ${function.id} requires coroutine lowering")
        val params = function.parameters.filter { function is IrConstructor || it.kind != IrParameterKind.DispatchReceiver }
        val statements = mutableListOf<String>()
        if (function is IrConstructor && function.isPrimary &&
            (function.parent as IrClass).declarations.any { it is IrConstructor && !it.isPrimary }) {
            statements.add("if (arguments[0] === __secondary) return arguments[1].apply(new.target,arguments[2]);")
        }
        if (function is IrConstructor && function.isPrimary && (function.parent as IrClass).kind == ClassKind.ENUM_CLASS) {
            // Enum initializers can read name and ordinal.
            statements.add("this.name = arguments[${params.size}];")
            statements.add("this.ordinal = arguments[${params.size + 1}];")
        }
        if (function !is IrConstructor) function.dispatchReceiverParameter?.let { dispatch ->
            statements.add("const ${id(dispatch)} = this;")
            val inner = function.parent as? IrClass
            if (inner?.isInner == true) {
                val outer = inner.parent as IrClass
                statements.add("const ${id(outer.thisReceiver!!)} = this.__outer;")
            }
        }
        for ((index, p) in function.parameters.withIndex()) {
            if (function !is IrConstructor && p.kind == IrParameterKind.DispatchReceiver) continue
            val default = p.defaultValue?.let { expression(it.expression) }
                ?: if (p.varargElementType != null) "[]"
                else if (function is IrSimpleFunction) inheritedDefault(function, index, function) else null
            if (default != null) statements.add("if (${id(p)} === undefined) ${id(p)} = $default;")
        }
        when (val body = function.body) {
            is IrBlockBody -> body.statements.forEach { statements.add(statement(it)) }
            is IrExpressionBody -> statements.add("return ${expression(body.expression)};")
            else -> out.fail(function, "Missing body for ${function.id}")
        }
        if (function is IrConstructor && !function.isPrimary)
            statements += "return ${id((function.parent as IrClass).thisReceiver!!)};"
        val code = token?.let { t ->
            block(listOf("const $t = {};", "try ${block(statements)} catch (e) { if (e === $t) return e.value; throw e; }"))
        } ?: block(statements)
        return params.joinToString(", ", "(", ") ") { id(it) } + code
    }

    private fun inlineBlock(value: IrExpression): String {
        wrappers++
        val body = try { statement(value, true) } finally { wrappers-- }
        return if (generator) "(yield* (function*() ${block(listOf(body))})())" else "(() => ${block(listOf(body))})()"
    }

    fun statement(node: IrStatement, result: Boolean = false): String = when (node) {
        is IrClass -> out.localClass(node)
        is IrVariable -> (if (node.isVar || node.initializer == null) "let " else "const ") +
            id(node) + (node.initializer?.let { " = " + expression(it) } ?: "") + ";"
        is IrLocalDelegatedProperty -> listOf<IrStatement?>(node.delegate, node.getter, node.setter).mapNotNull { it }
            .joinToString("\n") { statement(it) }
        is IrSimpleFunction -> "function ${id(node)}" + Body(out, node, this).function()
        is IrContainerExpression -> block(node.statements.mapIndexed { index, s ->
            statement(s, result && index == node.statements.lastIndex)
        })
        is IrWhen -> buildString {
            for ((index, branch) in node.branches.withIndex()) {
                if (index > 0) append(" else ")
                if (branch !is IrElseBranch) append("if (${expression(branch.condition)}) ")
                append(block(listOf(statement(branch.result, result))))
            }
        }
        is IrReturn -> {
            val destination = target(node.returnTargetSymbol.owner as? IrFunction ?: out.fail(node, "Block return"))
            val value = expression(node.value)
            if (destination === this && wrappers == 0) "return $value;"
            else {
                val t = destination.jumpToken()
                "$t.value = $value; throw $t;"
            }
        }
        is IrThrow -> "throw ${expression(node.value)};"
        is IrLoop -> loop(node)
        is IrBreakContinue -> {
            when {
                loops[node.loop] != wrappers -> {
                    // JS cannot directly break across an IIFE or inline lambda.
                    // Throw a private token caught only by this loop iteration.
                    val target = loopBody(node.loop) ?: out.fail(node, "No enclosing loop")
                    target.wrappedJumps.add(node.loop)
                    "throw ${id(node.loop)}_${if (node is IrBreak) "stop" else "next"};"
                }
                node is IrBreak -> "break ${id(node.loop)};"
                node.loop is IrDoWhileLoop -> "break ${id(node.loop)}_condition;"
                else -> "continue ${id(node.loop)};"
            }
        }
        is IrTry -> buildString {
            append("try " + block(listOf(statement(node.tryResult, result))))
            if (node.catches.isNotEmpty()) {
                val err = out.fresh("error")
                append(" catch ($err) {")
                for (branch in node.catches) {
                    val p = branch.catchParameter
                    append("if (${typeTest(p.type, err)}) ")
                    append(block(listOf("const ${id(p)} = $err;", statement(branch.result, result))))
                    append(" else ")
                }
                append("{ throw $err; }}")
            }
            node.finallyExpression?.let { append(" finally " + block(listOf(statement(it)))) }
        }
        is IrTypeOperatorCall -> if (node.operator == IrTypeOperator.IMPLICIT_COERCION_TO_UNIT)
            statement(node.argument) + (if (result) "\nreturn;" else "") else output(node, result)
        is IrInstanceInitializerCall -> initialize(node.classSymbol.owner, fn is IrConstructor && !fn.isPrimary)
        is IrDelegatingConstructorCall -> {
            val ctor = fn as? IrConstructor ?: out.fail(node, "Constructor delegation outside constructor")
            val c = ctor.parent as IrClass
            when {
                !ctor.isPrimary && node.symbol.owner.parent == c && !node.symbol.owner.isPrimary ->
                    "const ${id(c.thisReceiver!!)} = ${id(c)}.${id(node.symbol.owner)}.apply(this,[${arguments(node).joinToString()}]);"
                !ctor.isPrimary -> "const ${id(c.thisReceiver!!)} = Reflect.construct(${id(c)}, [${arguments(node).joinToString()}], this);"
                c.isInner -> delegate(node) + "this.__outer = ${id(ctor.dispatchReceiverParameter!!)};"
                else -> delegate(node)
            }
        }
        is IrEnumConstructorCall -> if (fn is IrConstructor) "" else output(node, result)
        is IrExpression -> output(node, result)
        else -> out.fail(node, "Statement ${node.toString()}")
    }

    private fun loopBody(loop: IrLoop): Body? =
        if (loop in loops) this else parent?.loopBody(loop)

    private fun guardLoop(label: String, body: String, next: String): String {
        val error = out.fresh("jump")
        return "try $body catch ($error) " + block(listOf(
            "if ($error === ${label}_stop) break $label;",
            "if ($error === ${label}_next) $next;",
            "throw $error;"
        ))
    }

    private fun loop(node: IrLoop): String {
        loops[node] = wrappers
        val label = id(node)
        try {
            if (node !is IrDoWhileLoop) {
                val condition = expression(node.condition)
                val body = block(listOfNotNull(node.body?.let { statement(it) }))
                if (node !in wrappedJumps) return "$label: while ($condition) $body"
                val guarded = guardLoop(label, block(listOf("if (!($condition)) break $label;", body)), "continue $label")
                return block(listOf("const ${label}_stop = {}, ${label}_next = {};",
                    "$label: while (true) ${block(listOf(guarded))}"))
            }
            // Kotlin permits a body local in the trailing condition. Allocate it
            // per iteration and route 'continue' through the condition.
            val steps = (node.body as? IrContainerExpression)?.statements ?: listOfNotNull(node.body)
            val scope = steps.filterIsInstance<IrVariable>().map { "let ${id(it)};" }.toMutableList()
            val body = steps.map { step ->
                if (step is IrVariable) step.initializer?.let { "${id(step)} = ${expression(it)};" } ?: ""
                else statement(step)
            }
            if (node in wrappedJumps) {
                scope.add("const ${label}_stop = {}, ${label}_next = {};")
                val guarded = guardLoop(label, block(body), "break ${label}_condition")
                scope.add("${label}_condition: ${block(listOf(guarded))}")
            } else scope += "${label}_condition: ${block(body)}"
            scope += "if (!(${expression(node.condition)})) break $label;"
            return "$label: while (true) ${block(scope)}"
        } finally {
            loops.remove(node)
        }
    }

    private fun dynamic(node: IrDynamicOperatorExpression): String {
        val member = node.receiver as? IrDynamicMemberExpression
        // KMR currently represents dynamic arithmetic as an invocation of
        // the corresponding Kotlin convention name (including explicit plus).
        if (node.operator == IrDynamicOperator.INVOKE && member != null &&
            member.memberName in setOf("plus", "minus", "times", "div", "rem") && node.arguments.size == 1) {
            return "__dynamicBinary(${expression(member.receiver)}, ${quote(member.memberName)}, ${expression(node.arguments.single())})"
        }
        val receiver = expression(node.receiver)
        val args = node.arguments.map(::expression)
        val op = node.operator
        return when (op) {
            IrDynamicOperator.INVOKE -> "($receiver)(${args.joinToString()})"
            IrDynamicOperator.ARRAY_ACCESS -> "($receiver)[${args.single()}]"
            IrDynamicOperator.POSTFIX_INCREMENT, IrDynamicOperator.POSTFIX_DECREMENT -> "($receiver${op.image})"
            IrDynamicOperator.PREFIX_INCREMENT, IrDynamicOperator.PREFIX_DECREMENT,
            IrDynamicOperator.UNARY_PLUS, IrDynamicOperator.UNARY_MINUS, IrDynamicOperator.EXCL -> "(${op.image}$receiver)"
            else -> "($receiver ${op.image} ${args.single()})"
        }
    }

    private fun propertyReference(e: IrRichPropertyReference): String {
        val property = e.reflectionTargetSymbol?.owner as? IrDeclarationWithName ?: out.fail(e, "Missing property reference")
        val local = property as? IrLocalDelegatedProperty
        val getter = local?.getter?.let(::id) ?: lambda(e.getterFunction)
        val setter = local?.setter?.let(::id) ?: e.setterFunction?.let { lambda(it) } ?: "null"
        val bound = e.boundValues.joinToString { expression(it) }
        return "__property(${quote(property.id)}, $getter, $setter, [$bound])"
    }

    private fun output(e: IrExpression, result: Boolean) = (if (result) "return " else "") + expression(e) + ";"

    fun expression(e: IrExpression): String = when (e) {
        is IrConst -> when (e.kind) {
            IrConstKind.Null -> "null"
            IrConstKind.String, IrConstKind.Char -> quote(e.value.toString())
            IrConstKind.Long -> "${e.value}n"
            else -> e.value.toString()
        }
        is IrGetClass -> "__classOf(${expression(e.argument)}, ${quote(e.argument.type.className() ?: "")})"
        is IrClassReference -> {
            val owner = e.symbol.owner as? IrClass ?: out.fail(e, "Unbound class literal")
            if (owner.inSource()) id(owner) else "__builtinClass(${quote(qualified(owner))})"
        }
        is IrGetValue -> {
            val value = e.symbol.owner
            if (value is IrVariable && value.isLateinit) "__lateinit(${id(value)}, ${quote(value.id)})" else id(value)
        }
        is IrSetValue -> "(${id(e.symbol.owner)} = ${expression(e.value)})"
        is IrGetField -> field(e)
        is IrSetField -> "(${field(e)} = ${expression(e.value)})"
        is IrGetObjectValue -> singleton(e)
        is IrGetEnumValue -> {
            val entry = e.symbol.owner
            val c = entry.parent as IrClass
            if (c.inSource()) "${id(c)}[${quote(entry.id)}]"
            else out.libraryConstant(c, entry.id)
        }
        is IrStringConcatenation -> e.arguments.joinToString(" + ", "(\"\" + ", ")") { "__str(${expression(it)})" }
        is IrFunctionExpression -> lambda(e.function)
        is IrDynamicMemberExpression -> "(${expression(e.receiver)})[${quote(e.memberName)}]"
        is IrDynamicOperatorExpression -> dynamic(e)
        is IrRichPropertyReference -> propertyReference(e)
        is IrRichFunctionReference -> bind(lambda(e.invokeFunction), e.boundValues)
        is IrFunctionReference -> bind(id(e.symbol.owner), e.arguments.mapNotNull { it })
        is IrVararg -> e.elements.joinToString(", ", "[", "]") {
            when (it) {
                is IrSpreadElement -> "..." + expression(it.expression)
                is IrExpression -> expression(it)
                else -> out.fail(e, "Vararg element")
            }
        }
        is IrTypeOperatorCall -> cast(e)
        is IrConstructorCall -> construct(e)
        is IrCall -> call(e)
        is IrContainerExpression, is IrReturn, is IrThrow, is IrWhen, is IrTry -> inlineBlock(e)
        else -> out.fail(e, "Expression ${e.toString()}")
    }

    private fun lambda(function: IrSimpleFunction): String {
        val js = Body(out, function, this).function()
        return "(function $js)"
    }

    private fun bind(function: String, bound: List<IrExpression>) =
        if (bound.isEmpty()) function else bound.joinToString(", ", "$function.bind(null, ", ")") { expression(it) }

    fun arguments(call: IrFunctionAccessExpression): List<String> =
        call.arguments.map { it?.let(::expression) ?: "undefined" }

    fun typeTest(type: IrType, x: String): String {
        val klass = type.classOrNull?.owner ?: return if (type.isMarkedNullable()) "true" else "$x != null"
        val test = when (qualified(klass)) {
            "kotlin.Any" -> "$x != null"
            "kotlin.String", "kotlin.Char" -> "typeof $x === 'string'"
            "kotlin.Boolean" -> "typeof $x === 'boolean'"
            "kotlin.Long" -> "typeof $x === 'bigint'"
            "kotlin.UByte", "kotlin.UShort", "kotlin.UInt", "kotlin.ULong" -> "$x?.__unsignedType === ${quote(klass.id)}"
            "kotlin.Byte", "kotlin.Short", "kotlin.Int" -> "Number.isInteger($x)"
            "kotlin.Number" -> "(typeof $x === 'number' || typeof $x === 'bigint')"
            "kotlin.Float", "kotlin.Double" -> "typeof $x === 'number'"
            in errorClasses -> "$x instanceof Error"
            "kotlin.collections.List", "kotlin.collections.MutableList" ->
                "(Array.isArray($x) || $x instanceof __AbstractList || $x?.__kotlinList === true)"
            "kotlin.Array" -> "Array.isArray($x)"
            "kotlin.collections.Map", "kotlin.collections.MutableMap", "kotlin.collections.LinkedHashMap", "kotlin.collections.HashMap" -> "$x instanceof Map"
            "kotlin.collections.Set", "kotlin.collections.MutableSet" -> "$x instanceof Set"
            else -> when {
                klass.inSource() -> "$x instanceof ${id(klass)}"
                isKmrPackage(qualified(klass)) -> "${out.irApi()}.matches($x, ${quote(klass.id)})"
                else -> out.fail(klass, "Type check ${qualified(klass)}")
            }
        }
        return if (type.isMarkedNullable()) "($x == null || $test)" else "($test)"
    }

    private fun cast(e: IrTypeOperatorCall): String {
        val arg = expression(e.argument)
        fun test() = typeTest(e.typeOperand, "x")
        return when (e.operator) {
            IrTypeOperator.INSTANCEOF -> "((x) => ${test()})($arg)"
            IrTypeOperator.NOT_INSTANCEOF -> "((x) => !${test()})($arg)"
            IrTypeOperator.SAFE_CAST -> "((x) => ${test()} ? x : null)($arg)"
            IrTypeOperator.CAST -> "((x) => ${test()} ? x : __fail('Invalid cast'))($arg)"
            IrTypeOperator.IMPLICIT_COERCION_TO_UNIT -> "void ($arg)"
            IrTypeOperator.IMPLICIT_NOTNULL -> "__notNull($arg)"
            IrTypeOperator.IMPLICIT_CAST, IrTypeOperator.IMPLICIT_INTEGER_COERCION, IrTypeOperator.REINTERPRET_CAST,
            IrTypeOperator.IMPLICIT_DYNAMIC_CAST -> arg
            IrTypeOperator.SAM_CONVERSION -> {
                val c = e.typeOperand.classOrNull?.owner ?: out.fail(e, "Unknown SAM type")
                if (qualified(c) == "kotlin.Comparator") return arg
                val method = c.declarations.filterIsInstance<IrSimpleFunction>().singleOrNull {
                    !it.isFakeOverride && it.body == null
                } ?: out.fail(e, "Unknown SAM method in ${c.id}")
                "__sam(${id(c)}, ${quote(out.slot(method))}, $arg)"
            }
        }
    }
}
