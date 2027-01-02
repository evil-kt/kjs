package dev.kjs.query

import kotlin.system.measureNanoTime
import java.io.File
import java.net.InetSocketAddress
import java.net.StandardProtocolFamily
import java.net.UnixDomainSocketAddress
import java.nio.channels.ServerSocketChannel
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.concurrent.CancellationException

private fun serviceBoundaries(socket: String, signature: String) {
    val offline = File(socket).resolveSibling("detached")
    val ir = File("$offline.ir")
    val snapshot = File("$socket.ir").toPath()
    val call = TypeCall(Binding("identity"), listOf(TsType("number")))
    try {
        Files.copy(snapshot, ir.toPath())
        val client = Inference(offline.path, compare = false)
        check(client.resolve(call) == Outcome.Resolved(TsType("number")))
        val pair = TsType("pair", parts = listOf(TsType("text", "score"), TsType("int")))
        val local = client.resolve(TypeCall(Binding("anything", signature), listOf(pair)))
        check(local is Outcome.Resolved && local.type.kind == "shape")
        // The socket does not exist. A real checker miss must remain visible.
        val failed = client.resolve(TypeCall(Binding("no_such_binding"), emptyList()))
        check(failed is Outcome.Failure && "unavailable" in failed.message)

        ir.appendText("corrupt")
        val broken = Inference(offline.path, compare = false)
        val error = broken.resolve(call)
        check(error is Outcome.Failure && "checksum" in error.message)
        Files.copy(snapshot, ir.toPath(), StandardCopyOption.REPLACE_EXISTING)
        check(broken.resolve(call) == Outcome.Resolved(TsType("number"))) // no negative cache
        val win = File.separatorChar == '\\'
        val family = if (win) StandardProtocolFamily.INET else StandardProtocolFamily.UNIX
        ServerSocketChannel.open(family).use { hanging ->
            if (win) {
                hanging.bind(InetSocketAddress("127.0.0.1", 0))
                val port = (hanging.localAddress as InetSocketAddress).port
                offline.writeText("$port " + "0".repeat(64))
            } else hanging.bind(UnixDomainSocketAddress.of(offline.path))
            val timeout = runCatching { TypeTransport(offline.path, {}, 70).exchange("{}\n") }.exceptionOrNull()
            check(timeout is InferenceProblem && "timed out" in timeout.message.orEmpty())
            var polls = 0
            val cancelled = runCatching {
                TypeTransport(offline.path, { if (++polls == 2) throw CancellationException() }).exchange("{}\n")
            }.exceptionOrNull()
            check(cancelled is CancellationException)
        }
    } finally {
        offline.delete()
        ir.delete()
    }
    println("Offline identity + record, failed worker, corrupt snapshot recovery, timeout and cancellation passed")
}

// Compiled next to the real FIR plugin. No Kotlin source parser, Node mock or
// second copy of the evaluator. Every local result below has a TS6 witness.
fun main(args: Array<String>) {
    val socket = args.first()
    val ts = Inference(socket)
    val snapshot = TypeSnapshot(socket)
    val shapes = ts.projection
    val local = LocalCalls(snapshot.plan, shapes.rows, false)
    val int = TsType("int")
    val number = TsType("number")
    val string = TsType("string")
    val bool = TsType("boolean")
    fun s(x: String) = TsType("text", x)
    fun list(vararg items: TsType) = TsType("list", parts = items.toList())
    fun pair(name: String, value: TsType) = TsType("pair", parts = listOf(s(name), value))
    fun record(vararg fields: TsType) = shapes.project(TsType("record", parts = fields.toList()))
    val person = record(field("id", number, false), field("name", string, true), field("rank", int, true))
    // Exercise the actual KMR surface used by the editor with the same local
    // record, including read/write types and prefix completion.
    val scope = shapes.scope(person.text)
    val types = dev.evilkt.kmr.type.TypeSystem(scopeProviders = listOf(dev.evilkt.kmr.type.ScopeProvider {
        if (it is dev.evilkt.kmr.type.ScopeRequest.Member && it.type == scope.receiver) listOf(scope) else emptyList()
    }))
    val members = types.memberScope(scope.receiver)
    val name = members.lookup(dev.evilkt.kmr.type.NameQuery("na",prefix=true)).single()
    check(name.name == "name" && name.resultType == string && name.writeType == string)
    check(members.lookup("id").single().writeType == null && members.lookup("missing").isEmpty())
    check(scope.single("name") == shapes.member(person.text,"name"))
    println("[kmr] KType, projected member scope and writability verified")
    val issues = mutableListOf<String>()
    var checked = 0
    var invalid = 0
    var deferred = 0
    var refined = 0

    fun view(t: TsType, depth: Int = 0): String = when {
        depth > 8 -> "..."
        t.kind == "shape" -> view(shapes.row(t.text).copy(text = ""), depth + 1)
        else -> t.kind + (if (t.text.isEmpty()) "" else "(" + t.text + ")") +
            if (t.parts.isEmpty()) "" else t.parts.joinToString(", ", "[", "]") { view(it, depth + 1) }
    }

    fun compare(name: String, vararg items: TsType, contract: String? = null) {
        val call = TypeCall(Binding(name, contract), items.toList())
        val evaluator = if (contract == null) local else LocalCalls(TypePlan.read(snapshot.contracts.getValue(contract)), shapes.rows, false)
        val result = evaluator.evaluate(call)
        val expected = ts.resolve(call)
        fun display(out: Outcome, project: Boolean): String = when (out) {
            is Outcome.Resolved -> try { view(if (project) shapes.project(out.type) else out.type) }
                catch (e: NoRule) { "unsupported " + e.reason }
            is Outcome.Invalid -> "invalid " + out.path + " " + out.message.substringBefore(" ")
            else -> out.toString()
        }
        val actual = display(result, true)
        val want = display(expected, false)
        val morePrecise = result is Outcome.Invalid && expected is Outcome.Invalid &&
            result.message.substringBefore(" ") == expected.message.substringBefore(" ") &&
            result.path.startsWith(expected.path + ".") && result.path.substringAfter('.').any(Char::isLetter)
        if (name.startsWith("matrix_") && (result is Outcome.Unsupported || actual.startsWith("unsupported "))) {
            check(expected is Outcome.Invalid || expected is Outcome.Resolved) { expected }
            deferred++
        } else if (morePrecise) {
            refined++
        } else if (actual != want || result is Outcome.Failure) {
            issues += "$name(${items.joinToString { view(it) }}): JVM $actual / TS $want" +
                if (expected is Outcome.Invalid) " ${expected.message}" else ""
        }
        checked++
        if (result is Outcome.Invalid) invalid++
    }

    for (arg in listOf(string, number, bool, int, TsType("int", "7"), person, unary("array", string))) {
        compare("identity", arg)
        compare("wrap", arg)
    }
    for (key in listOf("id", "name", "rank", "unknown")) {
        compare("get", person, s(key))
        compare("selected", person, list(s("name"), s(key)))
    }
    compare("selected", person, unary("array", string))
    compare("at", s("books"), list(s("id"), s("title")))
    compare("at", s("books"), list(s("id"), s("missing")))
    compare("at", s("notes"), list(s("title")))
    compare("at", s("missing"), list(s("id")))
    compare("select", list(s("title")), TsType("lambda", "1"))
    val book = record(field("title", string, true))
    compare("select", list(s("title")), TsType("function", parts = listOf(book, int)))
    compare("choose", person)
    compare("choose", person, string)
    compare("add", number, number, number)
    compare("add", number, string)
    compare("overloaded", bool)
    compare("overloaded", string)
    compare("overloaded", number)
    compare("keys", s("save"))
    compare("branch", string)
    compare("branch", number)
    compare("omit", person)
    compare("locked", person)
    compare("unlock", person)
    compare("partial", person)
    compare("required", record(field("name", string, true, true)))
    compare("defined", string)
    compare("defined", unary("nullable", string))
    for (fn in listOf(TsType("function", parts = listOf(string, number, int)), TsType("function", parts = listOf(bool, string)))) {
        compare("result", fn)
        compare("first", fn)
    }
    compare("element", unary("array", int))
    compare("element", string)
    compare("strings", person)
    compare("withoutRank", person)
    compare("combine", person)
    compare("undef", TsType("undefined"))
    compare("undef", TsType("null"))
    compare("optional")
    compare("optional", TsType("undefined"))
    compare("optional", TsType("null"))
    compare("nullValue", TsType("null"))
    compare("show")
    compare("both", TsType("int", "1"), TsType("int", "2"))
    compare("both", int, TsType("int", "8"))
    fun produced(name: String, input: TsType): TsType {
        val r = local.evaluate(TypeCall(Binding(name),listOf(input))) as Outcome.Resolved
        return shapes.project(r.type)
    }
    for (v in listOf(int,string,bool)) {
        for (name in listOf("branded","derived")) {
            compare(name,v)
            val wrapper = produced(name,v)
            compare("extract",wrapper)
            compare("takesDefault",wrapper)
            compare("defaultBranch",wrapper)
            compare("readSlot",wrapper)
            compare("observer",wrapper,TsType("function",parts=listOf(v,v,TsType("void"))))
        }
    }
    val fake = record(field("item",string,true))
    for (name in listOf("extract","takesDefault","defaultBranch","readSlot")) compare(name,fake)
    for (k in listOf("sync","post","invalid")) for (v in listOf("true","false")) {
        val value = shapes.projectResult(TsType("record",parts=listOf(field("flush",s(k),true),field("immediate",TsType("bool",v),true))))
        compare("options",value)
    }
    compare("optionalBag",person)
    compare("before",s("host"))
    compare("same",string,s("child"))
    compare("parameterless")
    compare("finite",record(field("visits",number,true)))
    compare("listener",TsType("lambda","0"))
    compare("listener",unary("function",bool))
    compare("named",unary("function",int))
    compare("mirror",record(field("label",string,true),field("title",string,true)))
    compare("fromReadonly",record(field("label",string,true)))
    compare("outputOnly")
    check(local.evaluate(TypeCall(Binding("changed"),listOf(s("label")))) is Outcome.Unsupported)
    for (v in listOf(string,number,int,bool)) {
        compare("indexed",v)
        compare("declaredIndex",v)
        compare("nameSet",v)
        compare("funObject",v)
        compare("valueOfFunction",produced("funObject",v))
        compare("pairValue",v)
    }
    // Prototype keys belong to the selected TS platform library. Keep this
    // as an explicit fallback, and ensure the number marker adds no new key.
    val hybrid = Inference(socket, compare = false)
    for (value in listOf(int, TsType("int", "-42"))) {
        val request = TypeCall(Binding("sameKeys"), listOf(value))
        check(local.evaluate(request) is Outcome.Unsupported)
        check(hybrid.resolve(request) == Outcome.Resolved(string))
    }
    val signature = snapshot.contracts.keys.single()
    compare("renamed", pair("zip", int), pair("town", s("Paris")), contract = signature)
    compare("renamed", pair("user", person), pair("active", bool), contract = signature)
    println("TS differential: $checked cases ($invalid invalid), ${issues.size} disagreements")
    val inputs = listOf(s("a"), string, int, TsType("int", "1"), TsType("numeric", "1.0"), number, TsType("bool", "true"),
        bool, TsType("null"), TsType("undefined"), unary("nullable", string), person, record(field("age", number, true)),
        record(field("name", string, true, true)), record(field("label", string, true)), list(s("a"), s("b")),
        list(s("a"), int), unary("array", int), unary("readonlyArray", string), TsType("function", parts = listOf(string, bool)))
    val cases = snapshot.plan.bindings.keys.filter { it.startsWith("matrix_") }
    for (name in cases) for (input in inputs) compare(name, input)
    val total = cases.size * inputs.size
    println("Type matrix: $total calls, ${total - deferred} decided, $deferred deferred, $refined more precise diagnostics")
    check(total >= 660 && total - deferred >= 500)
    for (issue in issues) println(issue)
    check(issues.isEmpty())
    serviceBoundaries(socket, signature)

    if (args.getOrNull(1) == "bench") {
        // Cold keys, warm VM. Use actual requests for all three paths, including
        // return projection. No cached result contributes to fresh timings.
        // No socket for local timings. A surprise fallback must fail the
        // run, not quietly mix IPC into the local numbers.
        val localEndpoint = File(socket).resolveSibling("benchmark")
        Files.copy(File("$socket.ir").toPath(), File("$localEndpoint.ir").toPath())
        val client = Inference(localEndpoint.path, compare = false)
        fun quantile(times: List<Long>, percentile: Int) = times.sorted()[times.size * percentile / 100] / 1000.0
        fun report(label: String, items: List<TypeCall>, client: Inference) {
            val times = items.map { call -> measureNanoTime {
                val r = client.resolve(call)
                check(r is Outcome.Resolved && r.type.kind != "dynamic") { "$label: $r" }
            } }
            println("$label: n=${items.size} p50=${quantile(times, 50)} us p95=${quantile(times, 95)} us")
        }
        val signals = List(200) { TypeCall(Binding("keys"), listOf(s("event$it"))) }
        val records = List(200) { TypeCall(Binding("record", signature), listOf(pair("name", s("user$it")), pair("age", int))) }
        // Use identical concrete requests on both paths. Distinct field names
        // exercise fresh shapes even after primitive widening. Getter bodies
        // have been inferred by K2, so the last two measure the final phase.
        val rows = List(200) { i ->
            val row = TsType("record",parts = listOf(field("name",string,true),field("count$i",int,true)))
            client.projection.project(row).also { check(it == ts.projection.project(row)) }
        }
        val vue = listOf("ref","reactive","computed","watch").map { name ->
            "vue.$name" to rows.map { item ->
                val getter = unary("function",item)
                val args = when (name) {
                    "computed" -> listOf(getter)
                    "watch" -> listOf(getter,TsType("function",parts=listOf(item,item,TsType("void"))))
                    else -> listOf(item)
                }
                TypeCall(Binding("vue.$name"),args)
            }
        }
        for ((label, batch) in listOf("mapped" to signals, "record" to records) + vue) {
            check(batch.toSet().size == batch.size)
            batch.take(40).forEach { client.resolve(it); ts.resolve(it) }
            report("$label JVM", batch.drop(40), client)
            report("$label cache", batch.drop(40), client)
            report("$label checker", batch.drop(40), ts)
        }
    }
}
