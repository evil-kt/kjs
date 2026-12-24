package dev.kjs.stdlib

import org.jetbrains.kotlin.ir.backend.js.transformers.irToJs.JsIrModuleHeader
import org.jetbrains.org.objectweb.asm.*
import org.jetbrains.org.objectweb.asm.Opcodes.*
import java.io.File

// The stock per-module linker exports only the definitions requested by
// other modules in THIS invocation. Future npm consumers are unknown. Keep
// the linker's own symbol IDs and naming algorithm, changing only that set.
fun includeBindings(header: JsIrModuleHeader, exports: MutableSet<String>) {
    if (header.externalModuleName != "kotlin-kotlin-stdlib") return
    for (id in header.definitions) if (id in header.nameBindings) exports.add(id)
}

// Used exclusively while building @evil-kt/stdlib. Neither the installed
// compiler nor the compiler class path of application builds is modified.
fun main(args: Array<String>) {
    val base = "org/jetbrains/kotlin/ir/backend/js/transformers/irToJs/"
    val owner = base + "JsIrModuleCrossModuleReferenceBuilder"
    val header = "L" + base + "JsIrModuleHeader;"
    val resource = "$owner.class"
    val reader = ClassReader(checkNotNull(object {}.javaClass.classLoader.getResourceAsStream(resource)).use { it.readBytes() })
    val writer = ClassWriter(reader, ClassWriter.COMPUTE_MAXS)
    var count = 0
    reader.accept(object : ClassVisitor(ASM9, writer) {
        override fun visitMethod(access: Int, name: String, desc: String, signature: String?, exceptions: Array<out String>?): MethodVisitor {
            val visitor = super.visitMethod(access, name, desc, signature, exceptions)
            if (name != "buildExportNames" || desc != "(I)V") return visitor
            count++
            return object : MethodVisitor(ASM9, visitor) {
                override fun visitCode() {
                    super.visitCode()
                    visitVarInsn(ALOAD, 0)
                    visitMethodInsn(INVOKEVIRTUAL, owner, "getHeader", "()" + header, false)
                    visitVarInsn(ALOAD, 0)
                    visitMethodInsn(INVOKEVIRTUAL, owner, "getExports", "()Ljava/util/Set;", false)
                    visitMethodInsn(INVOKESTATIC, "dev/kjs/stdlib/RuntimeExportsKt", "includeBindings",
                        "(" + header + "Ljava/util/Set;)V", false)
                }
            }
        }
    }, 0)
    check(count == 1) { "Incompatible Kotlin/JS export builder" }
    File(args.single(), resource).apply { parentFile.mkdirs(); writeBytes(writer.toByteArray()) }
}
