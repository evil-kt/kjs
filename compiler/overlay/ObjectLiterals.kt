package dev.kjs.backend

import java.io.File
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.IrCall
import org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.js.backend.ast.*
import org.jetbrains.org.objectweb.asm.*
import org.jetbrains.org.objectweb.asm.Opcodes.*

@OptIn(UnsafeDuringIrConstructionAPI::class)
fun objectData(js: JsExpression, call: IrCall): JsExpression {
    if (call.symbol.owner.name.asString()=="jsObjectData") {
        if (call.symbol.owner.fqNameWhenAvailable?.asString()!="dev.kjs.jsObjectData") return js
        val items = ((js as? JsInvocation)?.arguments?.singleOrNull() as? JsArrayLiteral)?.expressions ?: return js
        if (items.size%2!=0) return js
        val props = mutableListOf<JsPropertyInitializer>(
            JsPropertyInitializer.KeyValue(JsStringLiteral("__proto__"),JsNullLiteral()))
        for (i in items.indices step 2) {
            val key = items[i] as? JsStringLiteral ?: return js
            // A second __proto__ key is a syntax error, even when quoted.
            if (key.value=="__proto__") return js
            props.add(JsPropertyInitializer.KeyValue(key,items[i+1]))
        }
        return JsObjectLiteral(props)
    }
    return js
}

// Load version-checked overrides on the private linker class path. No
// compiler JAR, frontend plugin, KLIB or installed JS runtime is rewritten.
private const val IR = "org/jetbrains/kotlin/ir/"
private const val JS = IR+"backend/js/"
private const val HOOKS = "dev/kjs/backend/ObjectLiteralsKt"

fun main(args: Array<String>) {
    val out = File(args.single())
    fun patch(owner: String, method: String, signature: String, hook: (MethodVisitor) -> MethodVisitor) {
        val path = "$owner.class"
        val bytes = checkNotNull(object {}.javaClass.classLoader.getResourceAsStream(path)).use { it.readBytes() }
        val reader = ClassReader(bytes)
        val writer = ClassWriter(reader,ClassWriter.COMPUTE_MAXS)
        var count = 0
        reader.accept(object : ClassVisitor(ASM9,writer) {
            override fun visitMethod(access: Int, name: String, desc: String, signatureType: String?,
                                     exceptions: Array<out String>?): MethodVisitor {
                val next = super.visitMethod(access,name,desc,signatureType,exceptions)
                if (name!=method || desc!=signature) return next
                count++
                return hook(next)
            }
        },0)
        check(count==1) { "Unsupported Kotlin/JS backend $owner.$method" }
        File(out,path).apply { parentFile.mkdirs(); writeBytes(writer.toByteArray()) }
    }
    val result = "Lorg/jetbrains/kotlin/js/backend/ast/JsExpression;"
    val call = "L${IR}expressions/IrCall;L${JS}utils/JsGenerationContext;"
    patch(JS+"transformers/irToJs/IrElementToJsExpressionTransformer","visitCall","($call)$result") { next ->
        object : MethodVisitor(ASM9,next) {
            override fun visitInsn(op: Int) {
                if (op==ARETURN) {
                    visitVarInsn(ALOAD,1)
                    visitMethodInsn(INVOKESTATIC,HOOKS,"objectData","(${result}L${IR}expressions/IrCall;)$result",false)
                }
                super.visitInsn(op)
            }
        }
    }
}
