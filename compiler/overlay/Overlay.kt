package dev.kjs.compiler

import java.io.File
import java.util.zip.ZipFile
import org.jetbrains.org.objectweb.asm.*
import org.jetbrains.org.objectweb.asm.Opcodes.*

// Keep the compiler JAR intact. Only kjs invocations load these three classes.
fun main(args: Array<String>) {
    val out = File(args.first())
    val idea = args.getOrNull(1) == "--idea"
    val scopeOwner = "org/jetbrains/kotlin/fir/resolve/ScopeUtilsKt"
    val weak = "Ljava/lang/ref/WeakReference;"
    fun hookMethod(owner: String, name: String, descriptor: String, hook: String, first: Int, count: Int) {
        val path = "org/jetbrains/kotlin/$owner.class"
        val original = when {
            idea -> ZipFile(args[if (owner.startsWith("fir/")) 3 else 2]).use { jar ->
                jar.getInputStream(checkNotNull(jar.getEntry(path))).use { it.readBytes() }
            }
            else -> checkNotNull(object {}.javaClass.classLoader.getResourceAsStream(path)).use { it.readBytes() }
        }
        val reader = ClassReader(original)
        val writer = ClassWriter(reader, ClassWriter.COMPUTE_FRAMES)
        var patches = 0
        reader.accept(object : ClassVisitor(ASM9, writer) {
            override fun visitEnd() {
                if (idea) {
                    // The Kotlin plugin cannot resolve symbols from a child
                    // plugin. These slots hold weak JDK handles only.
                    fun slot(name: String) {
                        visitField(ACC_PUBLIC or ACC_STATIC or ACC_VOLATILE or ACC_SYNTHETIC,
                            "kjs_$name",weak,null,null).visitEnd()
                    }
                    if (hook == "subtyping") slot(hook)
                    if (hook == "members") { slot(hook); slot("nullableUnion") }
                }
                super.visitEnd()
            }
            override fun visitMethod(access: Int, method: String, desc: String, signature: String?,
                                     exceptions: Array<out String>?): MethodVisitor {
                val next = super.visitMethod(access,method,desc,signature,exceptions)
                if (method != name || descriptor != desc) return next
                patches++
                val ret = Type.getReturnType(desc).descriptor
                val params = Type.getArgumentTypes(desc).take(count).joinToString("") { it.descriptor }
                return object : MethodVisitor(ASM9,next) {
                    override fun visitInsn(op: Int) {
                        if (op == ARETURN) {
                            val signature = "($ret$params)$ret"
                            if (idea) {
                                val pass = Label()
                                val done = Label()
                                val slot = if (hook == "subtyping") reader.className else scopeOwner
                                visitFieldInsn(GETSTATIC,slot,"kjs_$hook",weak)
                                super.visitInsn(DUP)
                                visitJumpInsn(IFNULL,pass)
                                visitMethodInsn(INVOKEVIRTUAL,"java/lang/ref/WeakReference","get","()Ljava/lang/Object;",false)
                                super.visitInsn(DUP)
                                visitJumpInsn(IFNULL,pass)
                                visitTypeInsn(CHECKCAST,"java/lang/invoke/MethodHandle")
                                super.visitInsn(SWAP)
                                repeat(count) { visitVarInsn(ALOAD,first+it) }
                                visitMethodInsn(INVOKEVIRTUAL,"java/lang/invoke/MethodHandle","invokeExact",signature,false)
                                visitJumpInsn(GOTO,done)
                                visitLabel(pass)
                                super.visitInsn(POP)
                                visitLabel(done)
                            } else {
                                repeat(count) { visitVarInsn(ALOAD,first+it) }
                                visitMethodInsn(INVOKESTATIC,"dev/kjs/query/TsViewKt",hook,signature,false)
                            }
                        }
                        super.visitInsn(op)
                    }
                }
            }
        }, ClassReader.SKIP_FRAMES)
        check(patches == 1) { "Unexpected compiler API $owner.$name" }
        val file = File(out,path)
        file.parentFile.mkdirs()
        file.writeBytes(writer.toByteArray())
        println("[overlay] $owner.$name")
    }
    val type = "Lorg/jetbrains/kotlin/types/model/KotlinTypeMarker;"
    hookMethod("types/TypeCheckerState","customIsSubtypeOf","($type$type)Ljava/lang/Boolean;","subtyping",1,2)
    val fir = "Lorg/jetbrains/kotlin/fir/"
    hookMethod("fir/resolve/ScopeUtilsKt","classScope",
        "(${fir}types/ConeClassLikeType;${fir}FirSession;${fir}resolve/ScopeSession;" +
        "${fir}declarations/FirResolvePhase;${fir}types/ConeClassLikeLookupTag;${fir}symbols/impl/FirClassSymbol;)" +
        "${fir}scopes/FirTypeScope;","members",0,3)
    hookMethod("fir/types/ConeInferenceContext","unionTypeAttributes",
        "(Ljava/util/List;)Ljava/util/List;","nullableUnion",1,1)
}
