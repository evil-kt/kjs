package dev.kjs.kmr

import org.jetbrains.kotlin.ir.declarations.IrClass
import org.jetbrains.kotlin.ir.expressions.IrCall

// Link the public KMR IR API through the matching JS library. The KLIB
// supplies all declaration signatures. The runtime owns the opaque objects.
internal fun isKmrPackage(name: String): Boolean =
    name.startsWith("org.jetbrains.kotlin.ir.") || name.startsWith("org.jetbrains.kotlin.descriptors.") ||
        name.startsWith("org.jetbrains.kotlin.name.") || name == "org.jetbrains.kotlin.ir" ||
        name == "org.jetbrains.kotlin.ir.types" || name == "dev.evilkt.kmr.ir" ||
        name == "dev.evilkt.kmr.resolve.LibraryPlatform"

internal fun Emitter.irApi(): String = dependency("./kmr/kjs-kmr-frontend.mjs")

internal val numericCompanions = setOf("kotlin.Int", "kotlin.Short", "kotlin.Byte", "kotlin.Long", "kotlin.Char",
    "kotlin.Float", "kotlin.Double", "kotlin.UInt", "kotlin.UByte", "kotlin.UShort", "kotlin.ULong")

internal fun Emitter.libraryConstant(c: IrClass, name: String): String {
    if (name == "Companion" && qualified(c) == "kotlin.text.Regex") return "__regex"
    if (name == "Companion" && qualified(c) in numericCompanions) return "__limits[${quote(qualified(c))}]"
    if (qualified(c) == "kotlin.LazyThreadSafetyMode") return "__lazyModes[${quote(name)}]"
    if (!isKmrPackage(qualified(c))) fail(c, "Unknown constant ${qualified(c)}.$name")
    return "${irApi()}.constant(${quote(c.id)}, ${quote(name)})"
}

internal fun Emitter.libraryCall(site: IrCall, owner: String, member: String, args: List<String>): String {
    val api = irApi()
    if (owner == "dev.evilkt.kmr.ir" && member == "compileToIr" && args.size == 7) {
        for (i in 4..6) if (args[i] != "undefined")
            fail(site, "Only the default KMR frontend options are supported")
        return "$api.resolveModule(${args[0]}, ${args[1]}, ${args[2]}, ${args[3]})"
    }
    val receiver = args.first()
    if (member.startsWith("<get-") && member.endsWith(">")) {
        val key = member.removePrefix("<get-").removeSuffix(">")
        return "$api.read($receiver, ${quote(key)})"
    }
    if (member in setOf("asString", "getColumnNumber", "getLineNumber", "isMarkedNullable")) {
        val argument = args.getOrNull(1) ?: "0"
        return "$api.invokeMember($receiver, ${quote(member)}, $argument)"
    }
    fail(site, "Unlinked IR library member $owner.$member")
}
