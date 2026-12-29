package dev.kjs.query

// Only the parameter side needs solving when FIR already has a declared
// carrier<T>. Keep zero-argument overloads out, but never guess between
// competing one-argument signatures or discard a generic constraint.
internal fun TypePlan.acceptsOpaqueInput(carrier: TsType): Boolean {
    val signatures = bindings["__signature"]?.parts ?: return false
    if (signatures.any { it.kind != "signature" }) return false
    val signature = signatures.singleOrNull { it[1].parts.isNotEmpty() } ?: return false
    val parameter = signature[1].parts.singleOrNull() ?: return false
    val variable = signature[0].parts.singleOrNull() ?: return false
    val input = TsType("param",variable.text)
    if (parameter.kind != "required" || parameter.only != input || variable[0] != TsType.missing) return false

    // Check the payload in every branch without deciding a conditional
    // against a fabricated shape. An identity arm is valid only behind a
    // test for the carrier itself. Inspect aliases with a bounded budget.
    val field = carrier[1][0]
    var fuel = 48
    val guards = mutableSetOf<String>()
    val wrappers = mutableSetOf<String>()
    // The read transform must have an identity branch for the same input.
    // A constant alias (e.g. Read<T> = number) is not evidence of forwarding.
    fun retainsInput(t:TsType):Boolean {
        if (--fuel<0) return false
        return when(t.kind) {
            "ref" -> t.parts==listOf(input) && retainsInput(body(t))
            "if" -> t[0]==input && (t[2]==input || t[3]==input || retainsInput(t[3]))
            else -> false
        }
    }
    fun forwards(t: TsType, guard: String?): Boolean {
        if (--fuel < 0) return false
        return when (t.kind) {
            "param" -> {
                if (guard == null || t != input) return false
                guards.add(guard)
                true
            }
            "ref" -> {
                val target = body(t)
                val valid = forwards(target, guard)
                if (valid && target.kind in setOf("tagged","record")) wrappers.add(t.text)
                valid
            }
            "if" -> {
                // [T] extends [Carrier] is the non-distributive form of this guard.
                val tuple = t[0].kind=="tuple" && t[0].parts.size==1 && t[1].kind=="tuple" && t[1].parts.size==1
                val left = if (tuple) t[0].only else t[0]
                val right = if (tuple) t[1].only else t[1]
                val key = if (left == input && right.kind == "ref") right.text else guard
                forwards(t[2], key) && forwards(t[3], guard)
            }
            "intersection" -> t.parts.filterNot {
                it.kind == "tagged" && it[0] == TsType("record") && it.parts.drop(1).all { brand -> brand.optionalBrand() }
            }.singleOrNull()?.let { forwards(it, guard) } == true
            "tagged" -> forwards(t[0], guard)
            "record" -> t.parts.any { p ->
                if (p.text!=field.text || p.kind !in setOf("val","var")) return@any false
                val read=p[0]
                val write=p.parts.getOrNull(1) ?: read
                if (read==input) return@any field[0].kind!="var" || p.kind=="var" && write==input
                // A wrapper can compute its read view while explicitly accepting
                // both the original T and that view on write. Keep K2's declared
                // carrier for opaque payloads. Do not infer a structural TS row.
                p.kind=="var" && read.kind=="ref" && read.parts==listOf(input) &&
                    write.kind=="union" && write.parts.toSet()==setOf(input,read) && retainsInput(read)
            }
            else -> false
        }
    }
    return try { forwards(signature[2], null) && wrappers.containsAll(guards) } catch (_: NoRule) { false }
}

// Only decide a call when every competing overload can be ruled out. Keeping
// "maybe" separate is important for the error and dynamic fallback policies.
internal class LocalCalls(
    private val plan: TypePlan,
    private val rows: Map<String, TsType>,
    private val partial: Boolean,
    private val exactOptional: Boolean = false
) {
    fun evaluate(call: TypeCall): Outcome {
        val name = if (call.binding.signature == null) call.binding.name else "__signature"
        val overloads = plan.bindings[name]?.parts ?: return Outcome.Unsupported("no local declaration for $name")
        fun evaluateSignature(signature: TsType, shared: TsType? = null): Outcome =
            try { candidate(signature, call, TypeOperations(plan, rows, partial, arguments = call.arguments), shared) }
            catch (e: Mismatch) { Outcome.Invalid(e.path, e.diagnostic) }
            catch (e: NoRule) {
                // A complicated earlier argument or output must not mask a
                // separate, provably invalid argument under dynamic policy.
                knownMismatch(signature, call) ?: Outcome.Unsupported(e.reason, e.path)
            }
        if (overloads.size > 1 && call.typeArguments.isEmpty()) {
            val owner = overloads.firstOrNull { it.prepared?.text == "zero" && call.arguments.isEmpty() }
            if (owner != null) return evaluateSignature(owner)
            val common = overloads.firstNotNullOfOrNull { it.prepared?.takeIf { p -> p.text == "shared" } }
            if (common != null && call.arguments.none { it.kind == "lambda" }) {
                // Existence of an applicable overload is sufficient only for
                // an identical closed result, without contextual inference.
                for (signature in overloads) {
                    if (signature.kind != "signature" || signature[0].parts.isNotEmpty()) continue
                    val proved = evaluateSignature(signature,common.only)
                    if (proved is Outcome.Resolved) return proved
                }
            }
        }
        val results = overloads.map { evaluateSignature(it) }
        if (results.size == 1) return results.single()
        val viable = results.indices.filter { results[it] !is Outcome.Invalid }
        if (viable.isEmpty()) return Outcome.Invalid(
            results.filterIsInstance<Outcome.Invalid>().map { it.path }.distinct().singleOrNull() ?: "-1",
            "TS2769 No overload matches this call to $name"
        )
        val chosen = results[viable.first()]
        if (viable.size == 1 || chosen !is Outcome.Resolved) return chosen
        // Once a structured input has matched, an object catch-all later in
        // declaration order cannot displace it. Its callback may even expect
        // the original getter instead of the value it produces. A specialized
        // literal overload or an earlier uncertain candidate must still go to TS.
        val first = overloads[viable.first()]
        val arg = call.arguments.firstOrNull()
        // Map<K,V> also satisfies ReadonlyMap<K,V>, likewise for Set.
        // With a single container parameter of identical arguments the
        // first applicable signature wins, even for different results.
        val collection = first[1].parts.singleOrNull()?.only
        if (arg?.isHashCollection==true && collection?.isHashCollection==true &&
            call.arguments.size==1 && viable.drop(1).all { i ->
                val other = overloads[i][1].parts.singleOrNull()?.only
                results[i] is Outcome.Resolved && other?.isHashCollection==true &&
                    other.parts==collection.parts && overloads[i][0]==first[0]
            }) return chosen
        val typed = arg != null && (arg.evidence != null || arg.isFunction)
        val sequence = arg?.isSequence == true && first[1].parts.firstOrNull()?.let {
            plan.requiresSequence(it.only,first[0].parts)
        } == true
        if ((sequence || typed && first[1].parts.firstOrNull()?.only?.kind == "ref") &&
            viable.drop(1).all { i ->
                val other = overloads[i]
                if (other.kind != "signature" || other[2] != first[2] || other[1].parts.size != first[1].parts.size ||
                    other[1].parts.any { it.only.kind in setOf("text","numeric","bool") }) return@all false
                val formal = other[1].parts.firstOrNull()?.only
                val broad = formal?.kind == "param" && other[0].parts.any { it.text == formal.text && it[0].kind == "object" } &&
                    other[0].parts.none { other[2].parameter(it.text) }
                val equivalent = sequence && formal?.kind == "spreadTuple" && results[i] is Outcome.Resolved &&
                    (results[i] == chosen || arg?.evidence != null)
                broad || equivalent
            }) return chosen
        // An earlier (x: T[]) -> F<T[]> and a later (x: U) -> F<U>
        // describe the same template, but only the former infers literal
        // element types. Preserve the first applicable signature.
        if (call.arguments.size == 1 && arg?.kind == "list" && first[1].parts.size == 1 &&
            first[1][0].only.isArray && first[1][0].only[0].kind == "param" &&
            first[2].kind == "ref" && first[2].parts.singleOrNull() == first[1][0].only &&
            viable.drop(1).all { i ->
                val other = overloads[i]
                val parameter = other.parts.getOrNull(1)?.parts?.singleOrNull()?.only
                other.kind == "signature" && parameter?.kind == "param" &&
                    other[2] == first[2].copy(parts = listOf(parameter))
            }) return chosen
        return results.filterIsInstance<Outcome.Unsupported>().firstOrNull() ?: Outcome.Unsupported("ambiguous overload of $name")
    }

    private fun knownMismatch(sig: TsType, call: TypeCall): Outcome.Invalid? {
        if (sig.kind != "signature") return null
        val ops = TypeOperations(plan, rows)
        for ((i, param) in sig[1].parts.withIndex()) {
            val arg = call.arguments.getOrNull(i) ?: break
            if (arg.kind == "lambda" || param.kind == "rest" ||
                (arg.kind == "undefined" && param.kind == "optional")) continue
            try {
                val formal = plan.formalFor(param.only, arg, ops, i.toString())
                check(ops, arg, ops.eval(if (formal.kind=="structural") formal[1] else formal), i.toString())
            } catch (_: NoRule) {
                continue
            } catch (e: Mismatch) {
                return Outcome.Invalid(e.path, e.diagnostic)
            }
        }
        return null
    }

    private fun candidate(sig: TsType, call: TypeCall, ops: TypeOperations, shared: TsType?): Outcome {
        if (sig.kind != "signature") unsupported(sig.text)
        val params = sig[1].parts
        val rest = params.lastOrNull()?.kind == "rest"
        val fixed = if (rest) params.size - 1 else params.size
        val actual = if (call.arguments.none { it.kind=="spread" }) call.arguments else call.arguments.mapIndexed { i,t ->
            if (t.kind!="spread") t else {
                if (!rest || i<fixed || !params.last().only.isArray)
                    invalid(i.toString(),"TS2556 Spread requires an array rest parameter")
                t.only
            }
        }
        val min = params.indexOfLast { it.kind == "required" } + 1
        if (actual.size < min || !rest && actual.size > fixed) {
            invalid("-1", "TS2554 Expected " + (if (rest) "at least $min" else "$min..$fixed") + " arguments, got " + actual.size)
        }
        val args = if (!rest) actual else List(fixed) { actual.getOrNull(it) ?: TsType("undefined") } +
            TsType("tuple", parts = actual.drop(fixed))
        if (sig.prepared?.text == "defaults" && actual.isEmpty() && call.typeArguments.isEmpty())
            return Outcome.Resolved(sig[3].only,true)
        val vars = linkedMapOf<String, TsType>()
        val generics = sig[0].parts
        val checks = ArgumentChecks(plan,ops)
        fun facts(i: Int) = if (call.typeArguments.isEmpty()) sig.facts(i) else emptyList()
        if (args.size == 1 && !rest && checks.sameApplication(args[0],facts(0)))
            return Outcome.Resolved(args[0].widen())
        val transferred = if (args.size == 1 && !rest) checks.sourceBindings(args[0],facts(0)) else emptyMap()
        // A Kotlin-only type is opaque. It can pass through a free variable
        // unchanged, but cannot contribute invented JS properties or keys.
        for ((i, arg) in actual.withIndex()) if (arg.kind == "input") {
            val p = params.getOrNull(i)
            if (p?.only?.let { plan.head(it).members.any { v -> v.kind in setOf("any","unknown") } } == true) continue
            val variable = generics.singleOrNull { it.text == p?.only?.text }
            if (p?.kind != "required" || p.only.kind != "param" || variable?.get(0) != TsType.missing ||
                sig[2].kind != "param" || call.typeArguments.isNotEmpty()) {
                unsupported("Kotlin argument needs a structural TS declaration", i.toString())
            }
        }
        if (call.typeArguments.isNotEmpty() && (call.typeArguments.size > generics.size ||
            generics.drop(call.typeArguments.size).any { it[1] == TsType.missing })) {
            invalid("-1", "TS2558 Invalid number of type arguments for " + call.binding.name)
        }
        val paths = mutableMapOf<String, String>()
        val candidates = mutableMapOf<String, MutableList<TsType>>()
        val inputsOnly = mutableMapOf<String, MutableList<TsType>>()
        for ((name, value) in transferred) candidates[name] = mutableListOf(value)
        val formals = args.mapIndexed { i, arg ->
            if (i == 0 && transferred.isNotEmpty()) return@mapIndexed TsType("checked")
            if (!arg.isSequence && arg.kind !in setOf("dynamic","unknown","any","input","union","nullable") &&
                plan.requiresSequence(params[i].only,generics)) invalid(i.toString(), "TS2345 Expected an array")
            if (params[i].kind == "rest" && params[i].only.isArray &&
                arg.parts.all { checks.formal(params[i].only[0],it,generics,facts(i),i.toString()).kind == "checked" })
                TsType("checked")
            else checks.formal(params[i].only,arg,generics,if (params[i].kind=="rest") emptyList() else facts(i),i.toString())
        }.toMutableList()
        fun infer(formal: TsType, arg: TsType, path: String, input: Boolean = false, depth: Int = 0) {
            if (depth > 16) unsupported("generic inference budget",path)
            if (arg.kind == "lambda") return
            fun next(form: TsType, item: TsType, at: String = path, inverse: Boolean = input) =
                infer(plan.head(form), item, at, inverse, depth + 1)
            when {
                formal.kind == "structural" -> next(formal[0],arg)
                formal.kind == "param" -> {
                    (if (input) inputsOnly else candidates).getOrPut(formal.text) { mutableListOf() }.add(arg)
                    paths.putIfAbsent(formal.text, path)
                }
                formal.kind == "ref" && arg.application(formal.text) != null -> {
                    val actual = arg.application(formal.text)!!
                    formal.parts.zip(actual.parts).forEach { (p,v) -> next(p,v) }
                }
                formal.kind == "record" && arg.isObjectValue -> {
                    val fields = ops.record(arg).parts.associateBy { it.text }
                    for (p in formal.parts) {
                        val v = fields[p.text] ?: continue
                        if (p.kind !in setOf("method","pending") && v.kind !in setOf("remoteMethod","pending")) {
                            next(p[0],v[0],"$path.${p.text}")
                        }
                    }
                }
                formal.isArray && (arg.kind == "list" || arg.isTuple) ->
                    arg.parts.forEachIndexed { i, item -> next(formal.only, item, "$path.$i") }
                formal.isArray && arg.isArray -> next(formal[0], arg[0])
                formal.isIteratorProtocol -> arg.iterationItem(formal.kind)?.let { next(formal.only,it) }
                formal.isPromise && arg.isPromise -> next(formal.only,arg.only)
                formal.kind=="union" && formal.parts.size==2 -> {
                    val t = formal.parts.singleOrNull { it.kind=="param" }
                    val p = formal.parts.singleOrNull { it.isPromise }
                    if (t!=null && p?.only==t) next(t,if (arg.isPromise) arg.only else arg)
                }
                formal.isHashCollection && arg.isHashCollection && formal.parts.size == arg.parts.size ->
                    formal.parts.zip(arg.parts).forEach { (f,v) -> next(f,v) }
                formal.kind == "fn" && arg.kind == "function" -> {
                    next(formal[1],arg.parts.last())
                    formal[0].parts.zip(arg.parts.dropLast(1)).forEach { (p,v) -> next(p.only,v,path,true) }
                }
                formal.isTuple && arg.isTuple && arg.parts.size == formal.parts.size ->
                    arg.parts.forEachIndexed { i, item -> next(formal[i], item, "$path.$i") }
            }
        }

        args.forEachIndexed { i, arg ->
            val reverse = if (call.typeArguments.isEmpty())
                plan.reverseMap(formals[i],arg,generics,ops) else emptyMap()
            if (reverse.isEmpty()) infer(formals[i],arg,i.toString())
            else for ((variable,value) in reverse) infer(TsType("param",variable),value,i.toString())
        }
        if (call.typeArguments.isEmpty()) {
            // An already bound scalar key can select an otherwise hidden
            // inference position in the false arm of a conditional.
            for ((i, f) in formals.withIndex()) {
                if (f.kind != "if" || f[0].kind != "param" || f[3].kind != "param") continue
                val key = candidates[f[0].text]?.singleOrNull() ?: continue
                val owner = generics.find { it.text == f[0].text } ?: continue
                if (owner[0] != TsType.missing || key.widen().kind !in setOf("string","boolean","number","int")) continue
                val branch = f.copy(parts = f.parts.take(2) + listOf(TsType("yes"),TsType("no")))
                val selected = try { ops.eval(branch, mapOf(owner.text to key.widen())) } catch (_: NoRule) { null }
                if (selected == TsType("no")) {
                    formals[i] = f[3]
                    infer(f[3],args[i],i.toString())
                }
            }
        }
        val contextual = actual.any { it.kind == "lambda" }
        // In a call like listen({ source() }) { next, old -> ... }, FIR
        // hasn't resolved the first lambda yet. Its return variable can
        // already be used as an input to the second lambda. The final call
        // is checked again with both fully inferred function types.
        val dependent = actual.count { it.kind == "lambda" } > 1 && call.binding.signature == null
        fun producer(name: String, constraint: TsType?): TsType? {
            if (!dependent) return null
            val slot = formals.indices.singleOrNull { j ->
                val f = formals[j]
                args[j].kind == "lambda" && args[j].text in setOf("0","-1") &&
                    (f.kind == "fn" && f[0].parts.none { it.kind == "required" } && f[1] == TsType("param",name) ||
                        f == TsType("param",name) && constraint?.kind == "object")
            } ?: return null
            if (formals.indices.none { j -> j > slot && args[j].kind == "lambda" && formals[j].parameter(name) }) return null
            val result = TsType("callbackResult",slot.toString())
            return if (formals[slot].kind == "param") unary("function",result) else result
        }
        for ((i, generic) in generics.withIndex()) {
            val name = generic.text
            val values = (candidates[name] ?: inputsOnly[name]).orEmpty()
            if (values.size == 1 && !values.single().isSequence && values.single().kind !in setOf("dynamic","unknown","any","input")
                && plan.arrayConstraint(generic[0])) invalid(paths[name] ?: "-1","TS2345 Expected an array")
            if (values.isEmpty() && !sig[2].parameter(name) && formals.none { it.parameter(name) }) continue
            if (contextual && values.isEmpty() && call.typeArguments.size <= i &&
                generic[0].kind == "fn" && generic[1] == TsType.missing) continue
            val source = values.singleOrNull()?.takeIf { call.typeArguments.size <= i }
            val slot = paths[name]?.toIntOrNull()
            val provenBound = source != null && slot != null && formals[slot] == TsType("param",name) &&
                checks.bound(source, facts(slot))
            val constraint = if (provenBound) null else checks.constraint(generic[0],source,vars)
            val producer = if (values.isEmpty()) producer(name,constraint) else null
            val value = when {
                call.typeArguments.size > i -> call.typeArguments[i]
                values.isNotEmpty() -> {
                    val preserve = generic.kind == "const" || constraint?.members?.all {
                        it.kind in setOf("text", "string", "boolean", "number", "numeric", "bool")
                    } == true
                    val normalized = values.map { value ->
                        when {
                            value.kind == "list" -> if (generic.kind == "const") value.copy(kind = "readonlyTuple")
                                else unary("array", union(value.parts.map { it.widen() }))
                            preserve -> value
                            else -> value.widen()
                        }
                    }
                    if (!preserve && normalized.distinct().size > 1) unsupported("conflicting inference for $name")
                    union(normalized)
                }
                producer != null -> producer
                generic[1] != TsType.missing -> ops.eval(generic[1], vars)
                // An output-only variable cannot be inferred from an omitted
                // parameter. TS uses its constraint (otherwise unknown).
                params.take(actual.size).none { it.parameter(name) } -> constraint ?: TsType("unknown")
                contextual -> continue // K2 supplies the lambda result in phase two.
                else -> unsupported("unconstrained type parameter $name")
            }
            if (constraint != null && !ops.assignable(value, constraint)) {
                // Check each element separately so errors point at the literal,
                // not at the entire array or vararg.
                val path = paths[name] ?: "-1"
                value.resizeRisk(constraint)?.let { invalid(path,"TS2344 $it") }
                if (constraint.kind == "record" && value.kind in setOf("shape", "record")) check(ops, value, constraint, path)
                val parent = path.substringBefore('.').toIntOrNull()
                if (parent != null && parent in args.indices) {
                    val arg = args[parent]
                    if (params[parent].only.isArray && arg.kind == "list") {
                        arg.parts.forEachIndexed { j, element -> check(ops, element, constraint, "$parent.$j", true) }
                    }
                    if (params[parent].only.isArray && arg.isArray) {
                        mismatch(path, arg, unary(params[parent].only.kind, constraint))
                    }
                    if (params[parent].kind == "rest" && constraint.isArray) {
                        arg.parts.forEachIndexed { j, element -> check(ops, element, constraint[0], (parent + j).toString()) }
                    }
                }
                mismatch(path, value, constraint)
            }
            vars[name] = value
        }

        val contexts = mutableListOf<TsType>()
        for ((i, arg) in args.withIndex()) {
            val parameter = params[i]
            if (formals[i].kind == "checked") continue
            val formal = if (formals[i].kind == "if" && arg.isFunction) ops.eval(formals[i],vars) else formals[i]
            if (arg.kind == "lambda" && formal.kind == "param" && (arg.text.toIntOrNull() ?: 0) <= 0 &&
                (formal.text !in vars && generics.any { it.text == formal.text && it[0] == TsType.missing } ||
                    vars[formal.text] == unary("function",TsType("callbackResult",i.toString())))) {
                // Infer a zero-argument getter passed to a free T after K2
                // resolves the body. No input type has to be guessed here.
                contexts.add(TsType("inputs",i.toString()))
                continue
            }
            if (formal.kind == "fn" && arg.kind in setOf("lambda", "function")) {
                val count = if (arg.kind == "function") arg.parts.size-1 else
                    arg.text.toIntOrNull()?.takeIf { it >= 0 } ?: minOf(1,formal[0].parts.count { it.kind == "required" })
                if (formal[0].parts.any { it.kind == "rest" }) unsupported("variadic callback")
                if (count > formal[0].parts.size) invalid(i.toString(), "TS2345 Too many callback parameters")
                val inputs = formal[0].parts.take(count).map {
                    val v = ops.eval(it.only, vars)
                    if (it.kind == "optional") union(listOf(v,TsType("undefined"))) else v
                }
                if (arg.kind == "lambda") {
                    contexts.add(TsType("inputs",i.toString(),inputs))
                } else {
                    if (arg.parts.size - 1 > inputs.size) unsupported("callback arity")
                    arg.parts.dropLast(1).forEachIndexed { j, accepted ->
                        if (!ops.assignable(inputs[j], accepted)) mismatch(i.toString(), inputs[j], accepted)
                    }
                    if (checks.finite(arg.parts.last(),formal[1],vars)) continue
                    val expected = ops.eval(formal[1], vars)
                    if (expected.kind != "void") check(ops, arg.parts.last(), expected, i.toString())
                }
            } else {
                if (parameter.kind == "optional" && arg.kind == "undefined") continue
                if (checks.finite(arg,formal,vars)) continue
                if (formal.kind == "ref" && arg.application(formal.text) != null) {
                    val bound = arg.application(formal.text)!!
                    val params = plan.argumentsOf(formal).values
                    if (params.size != bound.parts.size) unsupported("incomplete type arguments",i.toString())
                    params.zip(bound.parts).forEach { (f,v) ->
                        val expected = ops.eval(f, vars)
                        // Some parameters only appear in a setter or a
                        // phantom position. Check the actual read surface
                        // before rejecting distinct generic arguments.
                        if (!ops.assignable(v,expected)) {
                            check(ops,arg,ops.eval(formal,vars),i.toString())
                            return@forEach
                        }
                    }
                    continue
                }
                val expected = ops.eval(if (formal.kind=="structural") formal[1] else formal, vars)
                if (parameter.kind == "rest" && expected.isArray) {
                    arg.parts.forEachIndexed { j, item -> check(ops, item, expected[0], (i + j).toString()) }
                } else check(ops, arg, expected, i.toString())
            }
        }
        if (contexts.isNotEmpty()) return Outcome.Resolved(TsType("context", parts = contexts))
        val precomputed = shared ?: sig.prepared?.takeUnless {
            it.text == "defaults" || it.text=="zero" && actual.isNotEmpty()
        }?.only
        val target = call.binding.name.takeIf {
            call.binding.signature == null && plan.bindings[it]?.parts?.size == 1 &&
                generics.size == vars.size && generics.isNotEmpty()
        }
        // The checker's shallow snapshot can hide named or nested payloads.
        // Prefer the symbolic declaration for a Promise. Keep the checker
        // result for complex payloads we cannot evaluate locally.
        val deferredPayload = precomputed?.members?.any { it.isContainer }==true
        if (precomputed != null && !deferredPayload) return Outcome.Resolved(precomputed, true)
        val issue = sig.projectionError?.takeUnless { partial }
        return try {
            Outcome.Resolved(ops.result(sig[2],vars,target), projectionError=issue)
        } catch (e: NoRule) {
            if (precomputed != null) return Outcome.Resolved(precomputed,true)
            if (issue == null) throw e
            Outcome.Invalid("-1",issue,projection=true)
        }
    }

    private fun check(ops: TypeOperations, value: TsType, expected: TsType, path: String, nested: Boolean = false) {
        if (expected.isHashCollection && value.kind=="input")
            invalid(path,"TS2345 Cannot prove native JS storage for " + expected.describe() +
                ". Use a native collection or asJs" + expected.collectionName() + "View().")
        value.resizeRisk(expected)?.let { invalid(path, (if (nested) "TS2322 " else "TS2345 ") + it) }
        if (value.kind in setOf("shape", "record") && expected.kind == "record") {
            val source = ops.record(value)
            if (source.text.isEmpty()) {
                if (weakMismatch(source, expected)) invalid(path, "TS2559 No properties in common with " + expected.describe())
                val actual = source.parts.associateBy { it.text }
                val expectedNames = expected.parts.mapTo(mutableSetOf()) { it.text }
                for (entry in expected.parts) {
                    val item = actual[entry.text]
                    if (entry.kind == "operator" && item?.kind != "operator")
                        invalid(path, "TS2345 Missing JS operator " + entry.text)
                    if (entry.kind == "pending" || item?.kind == "pending") unsupported("member needed for assignability",path)
                    val member = path + "." + entry.text
                    val display = member.substringAfter('.')
                    if (item == null) {
                        if (entry.optional) continue
                        val extra = (actual.keys - expectedNames).singleOrNull()
                        val suggestion = if (extra == null) "" else " (found '$extra')"
                        invalid(if (extra == null) path else "$path.!$extra",
                            "TS2345 Missing required property '$display'$suggestion, expected " + entry[0].describe())
                    }
                    if (item.optional && !entry.optional) invalid(member, "TS2345 Property '$display' may be missing")
                    if (entry.writable && value.evidence?.parts?.any { it.kind=="namedRef" } == true &&
                        (!item.writable || !ops.assignable(entry.writeType(exactOptional),item.writeType(exactOptional))))
                        invalid(member,"TS2345 Property '$display' cannot accept writes of type " + entry.writeType(exactOptional).describe())
                    val target = if (entry.optional && !exactOptional) union(listOf(entry[0], TsType("undefined"))) else entry[0]
                    check(ops, item[0], target, member)
                }
                return
            }
        }
        if (expected.isArray && value.kind == "list") {
            value.parts.forEachIndexed { i, item ->
                if (expected.kind=="array" && item.kind=="kotlin" && !ops.assignable(expected[0],item))
                    mismatch("$path.$i",item,expected[0],true)
                check(ops, item, expected[0], "$path.$i", true)
            }
            return
        }
        if (expected.isTuple && (value.isTuple || value.kind == "list") && expected.parts.size == value.parts.size) {
            value.parts.forEachIndexed { i, item -> check(ops, item, expected[i], "$path.$i", true) }
            return
        }
        if (!ops.assignable(value, expected)) mismatch(path, value, expected, nested)
    }

    private fun mismatch(path: String, value: TsType, expected: TsType, nested: Boolean = false): Nothing {
        val code = if (nested) "TS2322" else "TS2345"
        val label = path.substringAfter('.', "").takeIf { it.any(Char::isLetter) }?.let { "Property '$it'" } ?: "Argument"
        invalid(path, "$code $label of type " + value.describe() + " is not assignable to " + expected.describe())
    }
}
