package dev.kjs.query

// Signature layout: generic parameters, value parameters, symbolic result,
// optional prepared result/diagnostic, optional sparse argument checks.
internal val TsType.prepared get() = parts.getOrNull(3)?.takeIf { it.kind == "fixed" }
internal val TsType.projectionError get() = parts.getOrNull(3)?.takeIf { it.kind == "projectionError" }?.text
internal val TsType.checks get() = parts.getOrNull(4)?.takeIf { it.kind == "checks" }
internal fun TsType.facts(i: Int): List<TsType> =
    checks?.parts?.firstOrNull { it.text.toIntOrNull() == i }?.parts.orEmpty()

private val checked = TsType("checked")
private val emptyCallback = TsType("fn", parts = listOf(TsType("params"), TsType("void")))
private val TsType.noInputs get() = kind == "lambda" && text == "0" || kind == "function" && parts.size == 1

// Positive tests only. Failure leaves the symbolic parameter untouched for
// normal inference; it does not reject a value or invent a return type.
internal class ArgumentChecks(private val plan: TypePlan, private val ops: TypeOperations) {
    private var fuel = 1024

    private fun origin(arg: TsType, token: String): Boolean =
        arg.kind == "shape" && token.isNotEmpty() && plan.origins[arg.text] == token &&
            ops.record(arg).text == arg.text

    private fun options(arg: TsType, rule: TsType): Boolean {
        if (!arg.isObjectValue || arg.evidence != null) return false
        val row = ops.record(arg)
        if (row.text.isNotEmpty()) return false
        return row.parts.all { field ->
            if (--fuel < 0 || field.kind !in setOf("var", "val")) return@all false
            val target = rule.parts.firstOrNull { it.text == field.text }
            if (target == null) rule.text == "open" else
                target.kind != "reserved" && ops.assignable(field[0], TsType(target.kind))
        }
    }

    private fun proven(arg: TsType, rule: TsType): Boolean = when (rule.kind) {
        "scalar" -> arg.widen().kind == rule.text
        "numberValue" -> arg.kind == "numeric" && arg.text.toDoubleOrNull()?.let { it == rule.text.toDoubleOrNull() } == true
        "stringValue" -> arg.kind == "text" && arg.text == rule.text
        "from" -> origin(arg, rule.text)
        "fromElement" -> arg.kind == "list" && arg.parts.all { origin(it, rule.text) }
        "fromGetter" -> arg.kind == "function" && arg.noInputs && origin(arg.only, rule.text)
        "voidCallback" -> arg.kind == "function" && arg.noInputs
        "acceptFunction" -> arg.kind == "function"
        "options" -> options(arg, rule)
        else -> false
    }

    fun sameApplication(arg: TsType, facts: List<TsType>) =
        facts.any { it.kind == "sameApplication" && origin(arg, it.text) }

    fun sourceBindings(arg: TsType, facts: List<TsType>): Vars {
        val source = facts.firstOrNull { it.kind=="inferFrom" && origin(arg,it.text) } ?: return emptyMap()
        return source.parts.associate { slot ->
            val value = slot.only
            slot.text to if (value.kind != "slot") value else value.copy(parts=value.parts + arg)
        }
    }

    fun bound(arg: TsType, facts: List<TsType>) = facts.any { it.kind == "bound" && origin(arg, it.text) }

    fun formal(t: TsType, arg: TsType, generics: List<TsType>, facts: List<TsType>, path: String): TsType {
        if (facts.any { it.kind == "rejectScalar" && it.text == arg.widen().kind })
            invalid(path,"TS2345 Expected an object argument")
        if (arg.kind == "list" && facts.any { it.kind == "rejectArray" })
            invalid(path,"TS2345 Array length is incompatible with the string index signature")
        if (arg.noInputs && facts.any { it.kind == "voidCallback" }) return emptyCallback
        if (arg.kind !in setOf("input", "any", "unknown", "dynamic", "lambda") &&
            facts.any { try { proven(arg, it) } catch (_: NoRule) { false } }) return checked

        val head = plan.head(t)
        // A pure Kotlin function has none of the optional extension fields.
        // Never drop a required field or a property of Function itself.
        val form = if (head.kind == "intersection" && head[0].kind == "param" &&
            arg.isFunction && head.parts.drop(1).all { extra ->
                extra.kind == "record" && extra.parts.all { it.optional && it.text !in functionKeys }
            }) head[0] else head
        if (form.kind == "fn" && arg.noInputs) return form.copy(parts = listOf(TsType("params"),form[1]))
        if (form.kind == "param" && arg.kind == "lambda" && arg.noInputs) {
            val constraint = generics.find { it.text == form.text }?.get(0)
            if (constraint?.kind == "fn") return emptyCallback
        }
        if ((form.kind == "union" || form.isArray) &&
            generics.none { form.parameter(it.text) } && leaf(arg, form, 0))
            return checked
        return plan.formalFor(if (form != head) form else t, arg, ops, path)
    }

    // Test a *closed* union without evaluating unrelated branches. Do not
    // skip inference from T | Wrapper<T>, where branch selection binds T.
    private fun leaf(v: TsType, term: TsType, depth: Int): Boolean {
        if (--fuel < 0 || depth > 16 || v.kind in setOf("input","any","dynamic","unknown","lambda")) return false
        return try {
            val p = plan.head(term)
            when {
                p.kind == "union" -> p.parts.any { leaf(v,it,depth+1) }
                p.isArray && v.kind == "list" -> v.parts.all { leaf(it,p[0],depth+1) }
                p.kind in scalarKinds -> ops.assignable(v,p)
                else -> false
            }
        } catch (_: NoRule) { false }
    }

    // An open mapped constraint can be checked in the opposite direction:
    // visit the finite supplied fields. Do not turn this into a return row.
    fun finite(arg: TsType, expected: TsType, vars: Vars): Boolean {
        if (!arg.isObjectValue || arg.evidence != null || expected.kind !in setOf("ref","map")) return false
        return try {
            val body = if (expected.kind=="ref") plan.body(expected) else expected
            if (body.kind!="map" || body[0].kind!="string" || body[1]!=TsType.missing ||
                body[2].parameter(body.text)) return false
            val row = ops.record(arg)
            if (row.text.isNotEmpty()) return false
            val target = ops.eval(body[2],vars)
            row.parts.all { it.kind in setOf("var","val") && ops.assignable(it[0],target) }
        } catch (_: NoRule) { false }
    }

    fun constraint(t: TsType, value: TsType?, vars: Vars): TsType? {
        if (t == TsType.missing) return null
        if (value != null && finite(value,t,vars)) return null
        // Function inputs are contravariant. A getter accepting no parameters
        // only has to meet the return constraint.
        if (value?.kind == "function" && value.noInputs && t.kind == "fn")
            return emptyCallback.copy(parts = listOf(TsType("params"),ops.eval(t[1],vars)))
        return ops.eval(t,vars)
    }

    companion object {
        private val scalarKinds = setOf("text","numeric","bool","int","boolean","string","number",
            "null","undefined","void","unknown","any","object","callable")
        private val functionKeys = setOf("length","name","prototype","call","apply","bind","toString",
            "caller","arguments","constructor","valueOf","hasOwnProperty","isPrototypeOf","toLocaleString",
            "propertyIsEnumerable")
    }
}
