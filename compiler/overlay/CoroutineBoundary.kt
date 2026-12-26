package dev.kjs.backend

import java.io.File
import org.jetbrains.kotlin.ir.backend.js.utils.JsGenerationContext
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.expressions.IrCall
import org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI
import org.jetbrains.kotlin.ir.util.*
import org.jetbrains.kotlin.js.backend.ast.*
import org.jetbrains.org.objectweb.asm.*
import org.jetbrains.org.objectweb.asm.Opcodes.*

private val legacyRuntime = java.lang.Boolean.getBoolean("kjs.legacySharedPromises")

private fun JsExpression.withFlag(slot: Int, flag: JsExpression): JsExpression {
    check(this is JsInvocation && arguments.size==slot) { "Unexpected Kotlin/JS coroutine helper call" }
    arguments.add(flag)
    return this
}

// Select the convention by IR symbol and non-nullable payload, not by
// the export name, the generated JS spelling, or the runtime return value.
@OptIn(UnsafeDuringIrConstructionAPI::class)
fun jsBoundary(js: JsExpression, call: IrCall, context: JsGenerationContext): JsExpression {
    val backend = context.staticContext.backendContext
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
    val slot = when (call.coroutineCall(backend, context.currentFunction)) {
        null -> return js
        CoroutineCall.PROMISE_UNIT -> UNIT_SLOT
        CoroutineCall.LAMBDA_UNIT -> LAMBDA_UNIT_SLOT
        CoroutineCall.FORWARD_UNIT ->
            return js.withFlag(UNIT_SLOT,JsArrayAccess(JsNameRef("arguments"),JsIntLiteral(LAMBDA_UNIT_SLOT)))
        CoroutineCall.TAG_REFERENCE -> {
            val tag = JsInvocation(JsNameRef("for",JsNameRef("Symbol")),JsStringLiteral(TAG))
            val descriptor = JsObjectLiteral(listOf(
                JsPropertyInitializer.KeyValue(JsStringLiteral("value"),JsBooleanLiteral(true))))
            return JsInvocation(JsNameRef("defineProperty",JsNameRef("Object")),js,tag,descriptor)
        }
    }
    // The local stdlib fragment is discarded when using a shared runtime.
    // Only require the new calling convention for code that actually ships.
    if (legacyRuntime && context.currentFunction?.fileOrNull?.module !== backend.symbols.promisifyFunctionSymbol.owner.fileOrNull?.module)
        error("Suspend Unit exports require a shared stdlib with kjsStdlib.unitCompletion=1. Update or rebuild @evil-kt/stdlib.")
    return js.withFlag(slot,JsBooleanLiteral(true))
}

private val linkedModule = System.getProperty("kjs.linkModule")
private val moduleExport = org.jetbrains.kotlin.name.FqName("dev.kjs.JsModuleExport")

// Automatic exports belong to a package entry, not to every downstream
// application linking that package's KLIB. Keep explicit Kotlin annotations
// and compiler-provided exports on their normal path.
@OptIn(UnsafeDuringIrConstructionAPI::class)
fun ownExport(exported: Boolean, target: IrAnnotationContainer): Boolean {
    if (!exported || linkedModule==null || target !is IrDeclaration || !target.hasAnnotation(moduleExport))
        return exported
    return target.fileOrNull?.module?.name?.asString()?.removeSurrounding("<",">")==linkedModule
}

// Load version-checked overrides on the private linker class path. No
// compiler JAR, frontend plugin, KLIB or installed JS runtime is rewritten.
private const val IR = "org/jetbrains/kotlin/ir/"
private const val JS = IR+"backend/js/"
private const val HOOKS = "dev/kjs/backend/CoroutineBoundaryKt"

fun main(args: Array<String>) {
    val out = File(args.single())
    val lowering = JS+"lower/coroutines/ReplaceExportedSuspendFunctionsCallsWithTheirBridgeCall"
    val ctx = "L${JS}JsIrBackendContext;"
    val base = "org/jetbrains/kotlin/backend/common/BodyLoweringPass"
    val file = "L${IR}declarations/IrFile;"
    fun patch(owner: String, method: String, signature: String, hook: (MethodVisitor) -> MethodVisitor) {
        val path = "$owner.class"
        val bytes = checkNotNull(object {}.javaClass.classLoader.getResourceAsStream(path)).use { it.readBytes() }
        val reader = ClassReader(bytes)
        val writer = ClassWriter(reader,ClassWriter.COMPUTE_MAXS)
        var count = 0
        reader.accept(object : ClassVisitor(ASM9,writer) {
            var hasContext = false
            override fun visit(version: Int, access: Int, name: String, signature: String?, superName: String?,
                               interfaces: Array<out String>?) {
                if (owner==lowering) check(interfaces?.contains(base)==true) { "Unexpected JS lowering $owner" }
                super.visit(version,access,name,signature,superName,interfaces)
            }
            override fun visitField(access: Int, name: String, desc: String, signature: String?, value: Any?): FieldVisitor {
                if (name=="context" && desc==ctx) hasContext = true
                return super.visitField(access,name,desc,signature,value)
            }

            override fun visitEnd() {
                if (owner == lowering) {
                    // Complete the existing pass before appending any new
                    // file declarations. In IC this runs only on dirty IR.
                    check(hasContext) { "Unsupported coroutine lowering in $owner" }
                    super.visitMethod(ACC_PUBLIC,"lower","($file)V",null,null).apply {
                        visitCode()
                        visitVarInsn(ALOAD,0)
                        visitVarInsn(ALOAD,1)
                        visitMethodInsn(INVOKESPECIAL,base,"lower","($file)V",true)
                        visitVarInsn(ALOAD,0)
                        visitFieldInsn(GETFIELD,owner,"context",ctx)
                        visitVarInsn(ALOAD,1)
                        visitMethodInsn(INVOKESTATIC,"dev/kjs/backend/CoroutineInteropKt","lowerInvocations","($ctx$file)V",false)
                        visitInsn(RETURN)
                        visitMaxs(0,0)
                        visitEnd()
                    }
                }
                super.visitEnd()
            }

            override fun visitMethod(access: Int, name: String, desc: String, signatureType: String?,
                                     exceptions: Array<out String>?): MethodVisitor {
                val next = super.visitMethod(access,name,desc,signatureType,exceptions)
                check(owner!=lowering || name!="lower" || desc!="($file)V") { "Kotlin now owns file lowering" }
                if (name!=method || desc!=signature) return next
                count++
                return hook(next)
            }
        },0)
        check(count==1) { "Unsupported Kotlin/JS backend $owner.$method" }
        File(out,path).apply { parentFile.mkdirs(); writeBytes(writer.toByteArray()) }
    }
    val body = "L${IR}expressions/IrBody;L${IR}declarations/IrDeclaration;"
    patch(lowering,"lower","($body)V") { it }
    val annotated = "L${IR}declarations/IrAnnotationContainer;"
    patch(JS+"utils/AnnotationUtilsKt","isJsExport","($annotated)Z") { next ->
        object : MethodVisitor(ASM9,next) {
            override fun visitInsn(op: Int) {
                if (op==IRETURN) {
                    visitVarInsn(ALOAD,0)
                    visitMethodInsn(INVOKESTATIC,HOOKS,"ownExport","(Z$annotated)Z",false)
                }
                super.visitInsn(op)
            }
        }
    }
    val result = "Lorg/jetbrains/kotlin/js/backend/ast/JsExpression;"
    val call = "L${IR}expressions/IrCall;L${JS}utils/JsGenerationContext;"
    patch(JS+"transformers/irToJs/IrElementToJsExpressionTransformer","visitCall","($call)$result") { next ->
        object : MethodVisitor(ASM9,next) {
            override fun visitInsn(op: Int) {
                if (op==ARETURN) {
                    visitVarInsn(ALOAD,1)
                    visitVarInsn(ALOAD,2)
                    visitMethodInsn(INVOKESTATIC,HOOKS,"jsBoundary","($result$call)$result",false)
                }
                super.visitInsn(op)
            }
        }
    }
}
