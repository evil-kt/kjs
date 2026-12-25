package dev.kjs.compiler

import java.io.File
import java.util.zip.ZipFile
import org.jetbrains.org.objectweb.asm.*
import org.jetbrains.org.objectweb.asm.Opcodes.*
import org.jetbrains.kotlin.config.KotlinCompilerVersion

// Keep the compiler JAR intact. Only kjs invocations load these classes.
fun main(args: Array<String>) {
    val out = File(args.first())
    val idea = args.getOrNull(1) == "--idea"
    val scopeOwner = "org/jetbrains/kotlin/fir/resolve/ScopeUtilsKt"
    val weak = "Ljava/lang/ref/WeakReference;"
    val patched = mutableMapOf<String,ByteArray>()
    fun hookMethod(owner: String, name: String, descriptor: String, hook: String, first: Int, count: Int) {
        val path = "org/jetbrains/kotlin/$owner.class"
        val original = patched[path] ?: when {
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
                    if (hook == "subtyping" || hook == "diagnosticPath") slot(hook)
                    if (hook == "members") {
                        for (key in listOf(hook,"nullableUnion","classTest","dualDeclaration","typeDefaults","namedDiagnostic","expandAlias")) slot(key)
                    }
                }
                super.visitEnd()
            }
            override fun visitMethod(access: Int, method: String, desc: String, signature: String?,
                                     exceptions: Array<out String>?): MethodVisitor {
                val next = super.visitMethod(access,method,desc,signature,exceptions)
                if (method != name || descriptor != desc) return next
                patches++
                val ret = Type.getReturnType(desc).descriptor
                val params = (if (first==0 && access and ACC_STATIC==0) "L${reader.className};" else "") +
                    Type.getArgumentTypes(desc).take(count).joinToString("") { it.descriptor }
                return object : MethodVisitor(ASM9,next) {
                    override fun visitCode() {
                        super.visitCode()
                        val args = when (hook) {
                            "namedDiagnostic" -> listOf(0,1)
                            "classTest" -> listOf(0,2)
                            "dualDeclaration" -> listOf(1,4)
                            else -> return
                        }
                        val offset = if (access and ACC_STATIC == 0) 1 else 0
                        // Skip only a diagnostic fully handled by kjs. An
                        // absent host always falls through to stock K2.
                        val pass = Label()
                        val missing = Label()
                        val types = Type.getArgumentTypes(desc)
                        val render = hook == "namedDiagnostic"
                        val signature = args.joinToString("",if (render) "(Ljava/lang/StringBuilder;" else "(",")Z") { types[it].descriptor }
                        if (idea) {
                            visitFieldInsn(GETSTATIC,scopeOwner,"kjs_$hook",weak)
                            super.visitInsn(DUP)
                            visitJumpInsn(IFNULL,missing)
                            visitMethodInsn(INVOKEVIRTUAL,"java/lang/ref/WeakReference","get","()Ljava/lang/Object;",false)
                            super.visitInsn(DUP)
                            visitJumpInsn(IFNULL,missing)
                            visitTypeInsn(CHECKCAST,"java/lang/invoke/MethodHandle")
                        }
                        if (render) {
                            visitVarInsn(ALOAD,0)
                            visitMethodInsn(INVOKEVIRTUAL,reader.className,"getBuilder","()Ljava/lang/StringBuilder;",false)
                        }
                        for (arg in args) visitVarInsn(ALOAD,offset+arg)
                        if (idea) visitMethodInsn(INVOKEVIRTUAL,"java/lang/invoke/MethodHandle","invokeExact",signature,false)
                        else visitMethodInsn(INVOKESTATIC,"dev/kjs/query/TsViewKt",hook,signature,false)
                        visitJumpInsn(IFEQ,pass)
                        super.visitInsn(RETURN)
                        if (idea) { visitLabel(missing); super.visitInsn(POP) }
                        visitLabel(pass)
                    }

                    override fun visitInsn(op: Int) {
                        if (op == ARETURN) {
                            val signature = "($ret$params)$ret"
                            if (idea) {
                                val pass = Label()
                                val done = Label()
                                val slot = if (hook == "subtyping" || hook=="diagnosticPath") reader.className else scopeOwner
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
        val bytes = writer.toByteArray()
        patched[path] = bytes
        file.writeBytes(bytes)
        println("[overlay] $owner.$name")
    }
    val type = "Lorg/jetbrains/kotlin/types/model/KotlinTypeMarker;"
    hookMethod("types/TypeCheckerState","customIsSubtypeOf","($type$type)Ljava/lang/Boolean;","subtyping",0,3)
    val fir = "Lorg/jetbrains/kotlin/fir/"
    hookMethod("fir/resolve/ScopeUtilsKt","classScope",
        "(${fir}types/ConeClassLikeType;${fir}FirSession;${fir}resolve/ScopeSession;" +
        "${fir}declarations/FirResolvePhase;${fir}types/ConeClassLikeLookupTag;${fir}symbols/impl/FirClassSymbol;)" +
        "${fir}scopes/FirTypeScope;","members",0,3)
    hookMethod("fir/analysis/web/common/checkers/expression/FirAbstractNativeRttiChecker","checkTypeOperatorCall",
        "(${fir}analysis/checkers/context/CheckerContext;Lorg/jetbrains/kotlin/diagnostics/DiagnosticReporter;" +
        "${fir}expressions/FirTypeOperatorCall;)V","classTest",1,3)
    hookMethod("fir/analysis/checkers/expression/FirCastOperatorsChecker","check",
        "(${fir}analysis/checkers/context/CheckerContext;Lorg/jetbrains/kotlin/diagnostics/DiagnosticReporter;" +
        "${fir}expressions/FirTypeOperatorCall;)V","classTest",1,3)
    val pair = "${fir}symbols/FirBasedSymbol;Ljava/lang/String;${fir}declarations/FirFile;"
    hookMethod("fir/analysis/checkers/FirConflictsHelpersKt","collectTopLevelConflict",
        "(${fir}analysis/checkers/FirDeclarationCollector;$pair$pair)V","dualDeclaration",0,0)
    hookMethod("fir/resolve/providers/impl/FirTypeResolverImpl","initExplicitTypeArguments",
        "(Ljava/util/List;${fir}symbols/impl/FirClassLikeSymbol;Ljava/util/List;)${fir}diagnostics/ConeDiagnostic;",
        "typeDefaults",1,3)
    // 2.4.21 inlines expandIfTypeAlias in resolveType. Intercept the typed
    // expansion helper instead of depending on compiler local slot numbers.
    if (idea || KotlinCompilerVersion.VERSION != "2.4.21")
        hookMethod("fir/resolve/providers/impl/FirTypeResolverImpl","expandIfTypeAlias",
        "(${fir}types/ConeKotlinType;${fir}symbols/FirBasedSymbol;Z)${fir}types/ConeKotlinType;",
        "expandAlias",1,2)
    else hookMethod("fir/resolve/TypeExpansionUtilsKt","fullyExpandedType",
        "(${fir}types/ConeKotlinType;${fir}FirSession;Lkotlin/jvm/functions/Function1;)${fir}types/ConeKotlinType;",
        "expandLegacyAlias",0,2)
    hookMethod("fir/renderer/ConeTypeRendererForReadability","renderSimpleType",
        "(${fir}types/ConeSimpleKotlinType;Ljava/lang/String;)V","namedDiagnostic",1,2)
    // Retain the original factory, severity, range and quick fixes. Decorate
    // only the final message of a diagnostic involving a projected value.
    hookMethod("diagnostics/AbstractKtDiagnosticWithParametersRenderer","render",
        "(Lorg/jetbrains/kotlin/diagnostics/KtDiagnostic;)Ljava/lang/String;","diagnosticPath",1,1)
    hookMethod("fir/types/ConeInferenceContext","unionTypeAttributes",
        "(Ljava/util/List;)Ljava/util/List;","nullableUnion",1,1)
    if (!idea) patchFragmentName(out)
}

// The KLIB writer takes the suffix after the last dot as a fragment file
// name. An escaped package such as `@/books` has no dot. Keep the original
// package and symbol names, but never pass '/' to the leaf filename.
private fun patchFragmentName(out: File) {
    val path = "org/jetbrains/kotlin/library/impl/KlibMetadataComponentWriterImpl.class"
    val input = checkNotNull(object {}.javaClass.classLoader.getResourceAsStream(path))
    val reader = input.use { ClassReader(it.readBytes()) }
    val writer = ClassWriter(reader,ClassWriter.COMPUTE_MAXS)
    var count = 0
    reader.accept(object : ClassVisitor(ASM9,writer) {
        override fun visitMethod(access: Int, name: String, desc: String, signature: String?,
                                 exceptions: Array<out String>?): MethodVisitor {
            val next = super.visitMethod(access,name,desc,signature,exceptions)
            if (name != "writeTo") return next
            return object : MethodVisitor(ASM9,next) {
                override fun visitMethodInsn(op: Int, owner: String, method: String, desc: String, iface: Boolean) {
                    super.visitMethodInsn(op,owner,method,desc,iface)
                    if (owner=="kotlin/text/StringsKt" && method=="substringAfterLast\$default") {
                        count++
                        visitIntInsn(BIPUSH,'/'.code)
                        visitIntInsn(BIPUSH,'_'.code)
                        super.visitMethodInsn(INVOKEVIRTUAL,"java/lang/String","replace","(CC)Ljava/lang/String;",false)
                    }
                }
            }
        }
    },0)
    check(count==1) { "Incompatible KLIB fragment writer" }
    File(out,path).apply { parentFile.mkdirs(); writeBytes(writer.toByteArray()) }
}
