package dev.kjs.query

import java.io.IOException
import java.nio.file.Files
import java.nio.file.Path
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap

internal const val TYPE_IR_VERSION = "kjs-ts-3"

// The declaration IR, instantiated types and call arguments share this immutable
// tree. References, not object graphs or compiler symbols, cross session boundaries.
internal data class TsType(val kind: String, val text: String = "", val parts: List<TsType> = emptyList()) :
    dev.evilkt.kmr.type.KType {
    val only get() = parts.single()
    operator fun get(i: Int) = parts[i]
    val optional get() = kind.endsWith('?')
    val writable get() = kind.startsWith("var")
    // Only an inline object expression can carry a fresh literal row.
    val initializer get() = if (kind == "shape") parts.singleOrNull()?.takeIf { it.kind == "record" } else null

    fun encode(out: StringBuilder) {
        out.append(kind).append(':').append(parts.size).append(':').append(text.length).append(':').append(text)
        parts.forEach { it.encode(out) }
    }

    // Only needed on a checker miss. Avoid allocating any JSON on the local path.
    fun json(): String = buildString {
        initializer?.let { append(it.json()); return@buildString }
        append('[').append(quote(kind)).append(',').append(quote(text))
        // The reachable table contains the concrete public type application.
        // Never send the whole inheritance chain for every occurrence.
        if (kind != "shape") for (part in parts) append(',').append(part.json())
        append(']')
    }

    // KLIB metadata must preserve children of shape references, unlike the
    // compact wire representation used for a checker request.
    fun declarationJson(): String = buildString {
        append('[').append(quote(kind)).append(',').append(quote(text))
        for (part in parts) append(',').append(part.declarationJson())
        append(']')
    }

    companion object {
        val missing = TsType("missing")
        fun decode(input: String): TsType {
            var at = 0
            fun token(): String {
                val end = input.indexOf(':', at)
                require(end >= at && end - at <= 40)
                return input.substring(at, end).also { at = end + 1 }
            }
            fun read(depth: Int): TsType {
                require(depth <= 128)
                val tag = token()
                val n = token().toInt()
                val len = token().toInt()
                require(n in 0..65536 && len in 0..(input.length - at))
                val text = input.substring(at, at + len)
                at += len
                return TsType(tag, text, List(n) { read(depth + 1) })
            }
            return read(0).also { require(at == input.length) }
        }
    }
}

internal fun unary(kind: String, value: TsType) = TsType(kind, parts = listOf(value))
internal fun field(name: String, value: TsType, mutable: Boolean, optional: Boolean = false) =
    TsType((if (mutable) "var" else "val") + (if (optional) "?" else ""), name, listOf(value))

// Signature layout: generic parameters, value parameters, symbolic result,
// optional prepared result/diagnostic, optional sparse argument checks.
internal val TsType.prepared get() = parts.getOrNull(3)?.takeIf { it.kind == "fixed" }
internal val TsType.projectionError get() = parts.getOrNull(3)?.takeIf { it.kind == "projectionError" }?.text
internal val TsType.checks get() = parts.getOrNull(4)?.takeIf { it.kind == "checks" }
internal fun TsType.facts(i: Int): List<TsType> =
    checks?.parts?.firstOrNull { it.text.toIntOrNull() == i }?.parts.orEmpty()

internal data class TypePlan(val declarations: Map<String, TsType>, val bindings: Map<String, TsType>,
                             val uncheckedIndex: Boolean = false, val named: Map<String,TsType> = emptyMap(),
                             val exactOptional: Boolean = false) {
    // Tokens have meaning only in their own immutable declaration plan.
    val origins: Map<String, String> by lazy {
        buildMap {
            for (binding in bindings.values) for (sig in binding.parts) {
                val token = sig.checks?.text?.takeIf { it.isNotEmpty() } ?: continue
                val row = sig.prepared?.only ?: continue
                if (row.kind == "record" && row.text.isNotEmpty()) put(row.text, token)
            }
        }
    }

    companion object {
        fun read(plan: TsType): TypePlan {
            require(plan.kind == "plan" && plan.text == TYPE_IR_VERSION) { "Expected $TYPE_IR_VERSION declaration plan" }
            require(plan.parts.firstOrNull()?.kind == "definitions")
            require(plan.parts.drop(1).all { it.kind in setOf("binding","named") && it.parts.isNotEmpty() })
            return TypePlan(plan[0].parts.associateBy { it.text }, plan.parts.drop(1).filter { it.kind=="binding" }.associateBy { it.text },
                plan[0].text == "unchecked", plan.parts.drop(1).filter { it.kind=="named" }.associateBy { it.text })
        }
    }
}

internal class InferenceProblem(message: String, cause: Throwable? = null) : IOException(message, cause)

internal class TypeSnapshot(endpoint: String) {
    private val data = try {
        // Windows 上的临时快照要求读取方允许共享删除。
        val input = Files.readString(Path.of("$endpoint.ir"))
        val text = input.substringAfter('\n', "")
        val hash = MessageDigest.getInstance("SHA-256").digest(text.toByteArray())
        require(java.util.HexFormat.of().formatHex(hash) == input.substringBefore('\n')) { "declaration checksum mismatch" }
        TsType.decode(text).also {
            require(it.kind == "snapshot" && it.text == TYPE_IR_VERSION) { "Expected $TYPE_IR_VERSION snapshot" }
            require(it.parts.size >= 3 && it[0].kind == "environment" && it[1].kind == "fallback")
        }
    } catch (e: Exception) {
        throw InferenceProblem("Cannot read TS declaration snapshot: " + (e.message ?: e.javaClass.simpleName), e)
    }
    val environment = data[0].text
    val imports = data[0].parts.filter { it.kind == "import" }.associate { it.text to it.only.text }
    val fallback = data[1].text.also { require(it in setOf("typescript", "dynamic", "error")) }
    val exactOptional = data[1].parts.any { it.kind == "exactOptional" && it.text == "true" }
    private val libraries = data.parts.drop(3).filter { it.kind == "library" }.flatMap { it.parts }
    val plan = TypePlan.read(data[2]).copy(exactOptional=exactOptional).let { local ->
        val incoming = libraries.filter { it.kind=="catalog" }.flatMap { it.parts }
        if (incoming.isEmpty()) local else local.copy(
            declarations=incoming.filter { it.kind=="definition" }.associateBy { it.text } + local.declarations,
            named=incoming.filter { it.kind=="named" }.associateBy { it.text } + local.named)
    }
    val module = data[0].parts.firstOrNull { it.kind == "module" }?.text.orEmpty()
    val contracts = ConcurrentHashMap(data.parts.drop(3).filter { it.kind == "contract" }.associate { it.text to it.only })
    val projections = libraries.filter { it.kind == "projection" }
    private val bindings = data.parts.drop(3).filter { it.kind == "bindings" }.flatMap { it.parts }
    val views = bindings.filter { it.kind == "projection" }
    val lowerings = bindings.filter { it.kind == "lowering" }.associateBy { it.text }
    // A contract from a dependency may be used only by the matching binary
    // symbol. Import aliases and local functions with the same name are safe.
    private val rules = libraries.filter { it.kind == "rule" }.associate { (it.text to it[0].text) to it[1] }
    fun rule(binding: Binding) = rules[binding.declaration to binding.signature]
}

// File offsets belong to diagnostics, not inference cache identity. Distinct
// modules and snapshots each own a separate Inference instance.
internal data class CallSite(val file: String = "", val start: Int = -1, val end: Int = -1)
internal data class Binding(val name: String, val signature: String? = null, val declaration: String = name,
                           val dynamicResult: Boolean = false, val declaredCarrier: TsType? = null)
internal data class TypeCall(val binding: Binding, val arguments: List<TsType>, val typeArguments: List<TsType> = emptyList())
internal data class Query(val environment: String, val call: TypeCall, val site: CallSite)

internal sealed interface Outcome {
    data class Resolved(val type: TsType, val precomputed: Boolean = false, val projectionError: String? = null) : Outcome
    data class Invalid(val path: String, val message: String, val projection: Boolean = false) : Outcome
    data class Unsupported(val reason: String, val path: String = "-1") : Outcome
    // Transport and malformed declaration errors are never a dynamic fallback.
    data class Failure(val message: String) : Outcome
}

internal fun quote(text: String) = buildString {
    append('"')
    for (c in text) {
        if (c == '"' || c == '\\' || c.code < 32 || c.isSurrogate()) {
            append("\\u").append(c.code.toString(16).padStart(4, '0'))
        } else append(c)
    }
    append('"')
}
