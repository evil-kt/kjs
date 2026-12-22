package dev.kjs.probe

import java.io.File
import org.jetbrains.org.objectweb.asm.*
import org.jetbrains.org.objectweb.asm.Opcodes.*

// Generate a throwaway class path overlay from the locked compiler. Only the
// compiler processes launched by this experiment can see it.
fun main(args: Array<String>) {
    val out = File(args.first())
    fun hookMethod(owner: String, name: String, descriptor: String, hook: String, first: Int, count: Int) {
        val path = "org/jetbrains/kotlin/$owner.class"
        val original = if (hook == "nullability") File(out,"attributes/$path").readBytes()
            else checkNotNull(object {}.javaClass.classLoader.getResourceAsStream(path)).use { it.readBytes() }
        val reader = ClassReader(original)
        val writer = ClassWriter(reader, ClassWriter.COMPUTE_FRAMES)
        var patches = 0
        reader.accept(object : ClassVisitor(ASM9, writer) {
            override fun visitMethod(access: Int, method: String, desc: String, signature: String?,
                                     exceptions: Array<out String>?): MethodVisitor {
                val next = super.visitMethod(access,method,desc,signature,exceptions)
                if (method != name || descriptor != desc) return next
                patches++
                val ret = Type.getReturnType(desc).descriptor
                val params = Type.getArgumentTypes(desc).take(count).joinToString("") { it.descriptor }
                return object : MethodVisitor(ASM9,next) {
                    override fun visitCode() {
                        super.visitCode()
                        val pass = Label()
                        repeat(count) { visitVarInsn(Type.getArgumentTypes(desc)[it].getOpcode(ILOAD),first+it) }
                        visitMethodInsn(INVOKESTATIC,"org/jetbrains/kotlin/fir/types/NativeKt",hook,"($params)$ret",false)
                        super.visitInsn(DUP)
                        visitJumpInsn(IFNULL,pass)
                        super.visitInsn(ARETURN)
                        visitLabel(pass)
                        super.visitInsn(POP)
                    }
                }
            }
        }, ClassReader.SKIP_FRAMES)
        check(patches == 1) { "Unexpected compiler API $owner.$name" }
        val file = File(out,"$hook/$path")
        file.parentFile.mkdirs()
        file.writeBytes(writer.toByteArray())
        println("[overlay] $owner.$name")
    }
    val fir = "Lorg/jetbrains/kotlin/fir/"
    survey(File(args[1]),File(out,"review.tsv"))
    val cone = "${fir}types/ConeKotlinType;"
    hookMethod("fir/types/TypeUtilsKt","withAttributes","($cone${fir}types/ConeAttributes;)$cone","attributes",0,2)
    hookMethod("fir/types/TypeUtilsKt","withNullability",
        "(${cone}Z${fir}types/ConeTypeContext;${fir}types/ConeAttributes;Z)$cone","nullability",0,5)
    hookMethod("fir/types/ConeTypeUtilsKt","getConstructor",
        "(${fir}types/ConeRigidType;)${fir}types/ConeTypeConstructorMarker;","constructorOf",0,1)
}
