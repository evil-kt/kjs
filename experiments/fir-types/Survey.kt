package dev.kjs.probe

import java.io.File
import java.util.zip.ZipFile
import org.jetbrains.org.objectweb.asm.*
import org.jetbrains.org.objectweb.asm.Opcodes.*

// A review list, not a count of necessary patches. Some branches cover a
// narrower hierarchy, and non-exhaustive checks can silently take an else arm.
fun survey(compiler: File, output: File) {
    val matches = sortedSetOf<String>()
    val cone = Regex("org/jetbrains/kotlin/fir/types/(?:impl/)?Cone[A-Za-z]+Type(?:Impl)?")
    ZipFile(compiler).use { zip ->
        for (entry in zip.entries()) {
            if (!entry.name.startsWith("org/jetbrains/kotlin/fir/") || !entry.name.endsWith(".class")) continue
            val bytes = zip.getInputStream(entry).use { it.readBytes() }
            val reader = ClassReader(bytes)
            reader.accept(object : ClassVisitor(ASM9) {
                override fun visitMethod(access: Int, name: String, desc: String, signature: String?,
                                         exceptions: Array<out String>?): MethodVisitor {
                    val tests = sortedSetOf<String>()
                    var exhaustive = false
                    return object : MethodVisitor(ASM9) {
                        override fun visitTypeInsn(op: Int, type: String) {
                            if (op == INSTANCEOF && cone.matches(type)) tests.add(type.substringAfterLast('/'))
                            if (op == NEW && type == "kotlin/NoWhenBranchMatchedException") exhaustive = true
                        }
                        override fun visitEnd() {
                            if (exhaustive && tests.size >= 2)
                                matches.add("${reader.className}.$name\t${tests.joinToString(",")}\t$desc")
                        }
                    }
                }
            }, ClassReader.SKIP_DEBUG or ClassReader.SKIP_FRAMES)
        }
    }
    output.writeText(matches.joinToString("\n",postfix="\n"))
    println("[review] " + matches.size + " candidate methods in " +
        matches.map { it.substringBefore('.') }.distinct().size + " classes")
}
