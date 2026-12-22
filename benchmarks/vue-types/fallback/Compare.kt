package dev.kjs.query

import java.io.File
import java.security.MessageDigest

// Ignore unstable row IDs only. In particular do not conflate null with
// undefined, missing with required, getters with setters, or methods with
// data. No deferred member gets fetched for this comparison.
internal fun fingerprint(t: TsType, shapes: TypeProjection): String {
    fun normalize(v: TsType, ancestors: List<String>): TsType {
        if (v.kind=="shape") {
            val at=ancestors.indexOf(v.text)
            if (at>=0) return TsType("backref",at.toString())
            val row=shapes.rows[v.text] ?: return TsType("deferred")
            return normalize(row.copy(text=""),ancestors+v.text)
        }
        return v.copy(parts=v.parts.filterNot { it.kind=="evidence" }.map { normalize(it,ancestors) })
    }
    val bytes=buildString { normalize(t,emptyList()).encode(this) }.toByteArray()
    return java.util.HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes))
}

fun main(args: Array<String>) {
    val batch=TsType.decode(File(args.single()).readText())
    require(batch.kind=="batch" && batch.text==TYPE_IR_VERSION)
    for (entry in batch.parts.drop(1)) {
        val response=entry[1]
        val result=when (response.kind) {
            "error","failure" -> response.kind
            else -> try {
                val registry=TypeProjection()
                fingerprint(registry.project(response),registry)
            } catch (_:NoRule) { "unsupported" }
        }
        println(entry.text + "\t" + result)
    }
}
