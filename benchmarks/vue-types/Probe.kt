package dev.kjs.query

import java.io.File

// Run against the exact IR shipped by kjs. The JS driver also sends the
// checker result so both branches cross the same Kotlin projection boundary.
private fun view(t: TsType, shapes: TypeProjection, seen: Set<String> = emptySet()): String = when (t.kind) {
    "shape" -> when {
        t.text in seen -> "self"
        !shapes.rows.containsKey(t.text) -> "deferred"
        else -> view(shapes.rows.getValue(t.text), shapes, seen + t.text)
    }
    "record" -> t.parts.joinToString(",", "{", "}", limit = 200) {
        it.text + ":" + when (it.kind) {
            "remoteMethod" -> "method/" + it[0].text
            "pending" -> "pending"
            else -> it.kind + it.parts.joinToString(" / ") { child -> view(child, shapes, seen) }
        }
    }
    "array","readonlyArray" -> t.kind + "<" + view(t[0],shapes,seen) + ">"
    else -> if (t.parts.isEmpty()) t.kind else t.kind + t.parts.joinToString(",","<",">") { view(it, shapes, seen) }
}

private data class Result(val route: String, val reason: String, val type: String = "") {
    fun cells() = listOf(route, reason, type)
}

private fun project(outcome: Outcome, shapes: TypeProjection): Result {
    return when (outcome) {
        is Outcome.Resolved -> try {
            val t = shapes.project(outcome.type)
            val route = when {
                shapes.hasDynamic(t) -> "dynamic"
                outcome.precomputed -> "prepared"
                else -> "local"
            }
            Result(route, if (outcome.precomputed) "prepared" else "eval", view(t, shapes))
        } catch (e: NoRule) { Result("unsupported", e.reason) }
        is Outcome.Unsupported -> Result("unsupported", outcome.reason)
        is Outcome.Invalid -> Result("invalid", outcome.message)
        is Outcome.Failure -> Result("failure", outcome.message)
    }
}

fun main(args: Array<String>) {
    for (path in args) {
        val batch = TsType.decode(File(path).readText())
        require(batch.kind == "batch" && batch.text == TYPE_IR_VERSION)
        val plan = TypePlan.read(batch[0])
        // Also measure the expression without a precomputed TS result.
        val pure = TypePlan(plan.declarations, plan.bindings.mapValues { (_, entry) ->
            entry.copy(parts = entry.parts.map { sig -> sig.copy(parts = sig.parts.take(3)) })
        })
        val lines = batch.parts.drop(1).map { test ->
            val shapes = TypeProjection()
            val checker = TypeProjection()
            val name = test[0].text
            // Carry the live solver's wrapper identity across chained calls.
            // A structural TS-only copy does not include the local type args.
            fun input(t: TsType): TsType {
                if (t.kind == "producer") {
                    val call = TypeCall(Binding(t.text), t[0].parts.map(::input))
                    val r = LocalCalls(plan,shapes.rows,false).evaluate(call)
                    if (r is Outcome.Resolved) {
                        try { return shapes.project(r.type) } catch (_: NoRule) { /* use TS witness */ }
                    }
                    return shapes.project(t[1])
                }
                val result = t.copy(parts = t.parts.map(::input))
                return if (t.kind == "record") shapes.projectResult(result) else result
            }
            val params = test[0].parts.map(::input)
            val call = TypeCall(Binding(name), params)
            fun evaluate(model: TypePlan) = project(LocalCalls(model, shapes.rows, false).evaluate(call), shapes)
            val raw = evaluate(pure)
            val actual = evaluate(plan)
            val oracle = when (test[1].kind) {
                "error" -> Result("invalid", test[1].text)
                "failure" -> Result("failure", test[1].text)
                else -> project(Outcome.Resolved(test[1]), checker)
            }
            (listOf(test.text) + raw.cells() + actual.cells() + oracle.cells()).joinToString("\t") {
                it.replace(Regex("[\\t\\r\\n]+"), " ")
            }
        }
        File("$path.tsv").writeText(lines.joinToString("\n"))
    }
}
