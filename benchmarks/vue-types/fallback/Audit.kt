package dev.kjs.query

import java.io.File

// Scratch-only hook. Observe the real first miss. Never replace a local
// success or override a diagnostic, and never turn an unknown into "any".
internal object Audit {
    private val path = File(System.getenv("KJS_AUDIT_LOG"))
    private val level = System.getenv("KJS_AUDIT_MODE").toInt()

    fun observe(snapshot: TypeSnapshot, shapes: TypeProjection, query: Query, original: Outcome): Outcome {
        if (original !is Outcome.Unsupported || query.call.binding.signature != null) return original
        val call = query.call
        val plan = snapshot.plan
        val name = call.binding.name
        val binding = plan.bindings[name] ?: return original
        val meta = plan.bindings["$" + "audit." + name]?.only ?: return original

        // Counterfactual only. Keep exactly the same parameters, overloads,
        // constraints and return expression, but stop after checking arguments.
        // This result is logged only and can never be used to type a call.
        val test = binding.copy(parts = binding.parts.map { sig ->
            if (sig.kind != "signature") sig else sig.copy(parts=sig.parts.take(3)+unary("fixed",TsType("void")))
        })
        val masked = LocalCalls(TypePlan(plan.declarations,mapOf(name to test)),shapes.rows,false).evaluate(call)
        val arguments = when(masked) {
            is Outcome.Resolved -> "ok"
            is Outcome.Unsupported -> masked.reason
            is Outcome.Invalid -> "invalid"
            else -> "failure"
        }
        var result: Outcome = original
        var witness = ""
        var steps = ""
        var at = 0
        for (stage in 1..level) {
            val proof = Proof(plan,shapes,stage)
            val value = proof.solve(binding,meta,call.arguments) ?: continue
            val projected = try { shapes.projectResult(value) } catch (_: NoRule) { continue }
            result = Outcome.Resolved(projected)
            witness = view(projected,shapes)
            steps = proof.steps.joinToString("+")
            at = stage
            break
        }
        if (level>=5 && result is Outcome.Unsupported && meta[0].kind=="blocked") {
            val argsCheck=meta.copy(parts=listOf(unary("proof",TsType("void")))+meta.parts.drop(1))
            val proof=Proof(plan,shapes,4)
            if (masked is Outcome.Resolved || proof.solve(binding,argsCheck,call.arguments)==TsType("void")) {
                result=Outcome.Invalid("-1",meta[0].text)
                steps=if(masked is Outcome.Resolved)"declaredFailure" else
                    (proof.steps.filter { it.isNotBlank() }+"declaredFailure").joinToString("+")
                at=5
            }
        }
        val inputs = call.arguments.joinToString(",") { a ->
            if(a.kind=="function") "fn/"+(a.parts.size-1)+"/"+a.parts.last().kind else a.kind
        }
        val key=if (result is Outcome.Resolved) fingerprint(result.type,shapes) else ""
        path.appendText(listOf(name,original.reason,arguments,inputs,at,steps,witness,query.site.start,key)
            .joinToString("\t") { it.toString().replace(Regex("[\\t\\r\\n]+"), " ") } + "\n")
        return result
    }
}

// A positive-only experiment. Missing evidence means "keep asking the stock
// solver". It is not the complete TS assignability algorithm.
private class Proof(val plan: TypePlan, val shapes: TypeProjection, val stage: Int) {
    val steps = linkedSetOf<String>()
    private val ops = TypeOperations(plan,shapes.rows)
    private var fuel = 1024

    fun solve(binding: TsType, meta: TsType, actual: List<TsType>): TsType? {
        val proof=meta[0]
        val shared=proof.text=="sameResult"
        val unique=proof.text=="zero" && actual.isEmpty()
        if (stage>=2 && !shared && binding.parts.size>1 && actual.size==1 && actual[0].kind=="list" &&
            actual[0].parts.isNotEmpty() && actual[0].parts.all { it.kind=="text" }) {
            val candidates=binding.parts.filterIndexed { i,s ->
                val params=meta[i+1]
                s.kind!="signature" || (params.text.toInt()<=1 && params.parts.isNotEmpty() &&
                    params[0].parts.none { it.kind=="rejectArray" })
            }
            if (candidates.size==1 && candidates.single()[1].parts.firstOrNull()?.only?.isArray==true) {
                val picked=binding.copy(parts=candidates)
                val reduced=TypePlan(plan.declarations,mapOf(binding.text to picked))
                val r=LocalCalls(reduced,shapes.rows,false).evaluate(TypeCall(Binding(binding.text),actual))
                if (r is Outcome.Resolved) {
                    steps.add("arrayOverload")
                    return r.type
                }
            }
        }
        if (binding.parts.size>1 && !shared && !unique) return null
        for ((i,sig) in binding.parts.withIndex()) {
            if (sig.kind!="signature") continue
            val params=sig[1].parts
            val rest=params.lastOrNull()?.kind=="rest"
            if (rest && (stage<2 || !params.last().only.isArray)) continue
            if (actual.size<meta[i+1].text.toInt() || !rest&&actual.size>params.size) continue
            if (sig[0].parts.isNotEmpty() && shared) continue // prove a closed overload
            steps.clear()
            try {
                val vars=linkedMapOf<String,TsType>()
                var ok=true
                for ((j,value) in actual.withIndex()) {
                    val slot=minOf(j,params.lastIndex)
                    val target=if (params[slot].kind=="rest") params[slot].only[0] else params[slot].only
                    if (value.kind=="undefined" && params[slot].kind=="optional") continue
                    if (!accept(value,target,sig[0].parts,vars,meta[i+1][slot])) {
                        ok=false
                        break
                    }
                }
                if (!ok) continue
                val context=actual.mapIndexedNotNull { j,arg ->
                    if (arg.kind=="lambda") TsType("inputs",j.toString()) else null
                }
                if (context.isNotEmpty()) {
                    if (shared) continue
                    return TsType("context",parts=context)
                }
                if (proof.kind=="proof" && (proof.text!="zero" || unique)) {
                    steps.add(proof.text)
                    return if (proof.text=="existing") sig[3].only else proof.only
                }
                if ("sameApplication" in steps && actual.size==1) return actual[0]
                if (sig[2].kind=="param" && sig[2].text in vars) return vars.getValue(sig[2].text)
                if (sig[2].kind in setOf("void","boolean","number","string")) return sig[2]
            } catch (_: NoRule) {
                // A different closed overload with the same result might work.
            }
        }
        return null
    }

    private fun accept(v: TsType, p: TsType, generics: List<TsType>, vars: MutableMap<String,TsType>, extra: TsType): Boolean {
        if (--fuel<0 || v.kind in setOf("unknown","any","dynamic","input") ||
            v.kind=="lambda" && v.text!="0") return false
        fun fits(f: TsType) = accept(v,f,generics,vars,TsType.missing)
        val t=plan.head(p)
        if (stage>=2 && extra.kind=="facts") {
            for (fact in extra.parts) {
                val matched=when (fact.kind) {
                    "voidCallback" -> v.kind=="lambda" || v.kind=="function" && v.parts.size==1
                    "numberValue" -> v.kind=="numeric" && v.text.toDouble()==fact.text.toDouble()
                    "stringValue" -> v.kind=="text" && v.text==fact.text
                    "scalar" -> v.widen().kind==fact.text
                    "bag","emptyBag" -> if (!v.isObjectValue || v.evidence!=null) false else {
                        val row=ops.record(v)
                        row.text.isEmpty() && row.parts.all { f ->
                            val key=fact.parts.find { it.text==f.text }
                            f.kind in setOf("var","val") &&
                                (if (key==null) fact.text=="open" else
                                    key.kind!="notChecked" && ops.assignable(f[0],TsType(key.kind)))
                        }
                    }
                    else -> false
                }
                if (matched) {
                    steps.add(fact.kind)
                    return true
                }
            }
        }
        if (stage>=3 && extra.kind=="facts") for (fact in extra.parts) {
            val matched=when (fact.kind) {
                "origin","compareRow" -> same(v,fact)
                "arrayOf" -> v.kind=="list" && v.parts.all { item -> fact.parts.any { same(item,it) } }
                "sameApplication","bounded" -> same(v,fact.only)
                "augmented" -> stage>=4 && same(v,fact.only)
                "returns" -> stage>=4 && v.kind=="function" && v.parts.size==1 && same(v.only,fact.only)
                else -> false
            }
            if(matched) {
                steps.add(fact.kind)
                if (fact.kind=="bounded") vars[p.text]=v
                return true
            }
        }
        if (t.kind=="union") {
            // For this shortcut do not bind a variable from a union member.
            if (generics.any { t.parameter(it.text) }) return false
            for (arm in t.parts) {
                val save=steps.toList()
                if (try { fits(arm) } catch (_: NoRule) { false }) {
                    steps.add("union")
                    return true
                }
                steps.retainAll(save.toSet())
            }
            return false
        }
        if (t.kind=="param") {
            val g=generics.find { it.text==t.text } ?: return false
            if (t.text in vars) return ops.assignable(v,vars.getValue(t.text))
            if (g[0]!=TsType.missing && !fits(g[0])) return false
            if (v.kind=="lambda" && g[0]==TsType.missing) return false
            vars[t.text]=v.widen()
            return true
        }
        if (t.kind=="if" && t[0].kind=="param" && t[0].text in vars &&
            t[2].kind=="param" && t[3].kind=="param" && t[3].text !in vars) {
            // Bind the discriminator first. If the branch is still open the
            // evaluator will throw, never assume the negative branch.
            val left=TsType("yes")
            val right=TsType("no")
            val decision=ops.eval(t.copy(parts=t.parts.take(2)+listOf(left,right)),vars)
            if (decision!=right) return false
            steps.add("conditional")
            return fits(t[3])
        }
        if (t.kind=="intersection" && t[0].kind=="param" && v.isFunction &&
            t.parts.drop(1).all { it.kind=="record" && optionalExtension(it) }) {
            steps.add("optionalExtension")
            return fits(t[0])
        }
        if (t.kind=="fn" && v.isFunction) {
            val arity=if (v.kind=="lambda") 0 else v.parts.size-1
            if (arity>t[0].parts.size) return false
            for (j in 0 until arity) {
                if (t[0][j].kind!="required" || !ops.assignable(ops.eval(t[0][j].only,vars),v[j])) return false
            }
            if (arity<t[0].parts.size) steps.add("unusedInputs")
            return v.kind=="lambda" || t[1].kind=="void" ||
                accept(v.parts.last(),t[1],generics,vars,TsType.missing)
        }
        if (t.kind=="ref") {
            val body=plan.body(t)
            if (body.kind=="extends" && body.parts.size==2 && body[0].kind=="callable" &&
                body[1].kind=="record" && optionalExtension(body[1]) && v.kind=="function") {
                steps.add("functionBase")
                return true
            }
            if (stage>=2 && body.kind=="map" && body[0].kind=="string" && body[1]==TsType.missing &&
                !body[2].parameter(body.text) && v.isObjectValue && v.evidence==null) {
                val row=ops.record(v)
                if (row.text.isNotEmpty() || row.parts.any { it.kind !in setOf("var","val") }) return false
                steps.add("finiteRecord")
                return row.parts.all { accept(it[0],body[2],generics,vars,TsType.missing) }
            }
        }
        if (t.isArray && v.kind=="list") return v.parts.all { accept(it,t[0],generics,vars,TsType.missing) }
        if (v.kind=="lambda") return false
        return t.kind in setOf("text","numeric","bool","int","boolean","string","number","null","undefined",
            "void","unknown","any","object","callable") && ops.assignable(v,t)
    }

    private fun optionalExtension(row: TsType) = row.parts.all { it.optional &&
        it.text !in setOf("length","name","prototype","call","apply","bind","toString","caller","arguments") }

    private fun same(v: TsType, source: TsType): Boolean {
        if(v.kind!="shape")return false
        return when(source.kind) {
            "oneOf" -> source.parts.any { same(v,it) }
            "origin" -> v.text==source.text && shapes.rows[v.text]?.text==source.text
            "compareRow" -> v==shapes.project(source.only)
            else -> false
        }
    }
}
