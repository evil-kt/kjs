@file:OptIn(org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI::class, org.jetbrains.kotlin.ir.ObsoleteDescriptorBasedAPI::class)
package dev.kjs.dev

import java.io.ByteArrayOutputStream
import java.io.File
import org.jetbrains.kotlin.backend.common.phaser.then
import org.jetbrains.kotlin.backend.common.serialization.*
import org.jetbrains.kotlin.backend.common.serialization.proto.IrFile as ProtoFile
import org.jetbrains.kotlin.cli.common.ExitCode
import org.jetbrains.kotlin.cli.common.arguments.K2JSCompilerArguments
import org.jetbrains.kotlin.cli.common.messages.MessageCollector
import org.jetbrains.kotlin.cli.js.K2JSCompiler
import org.jetbrains.kotlin.cli.pipeline.web.*
import org.jetbrains.kotlin.cli.pipeline.web.js.JsIncrementalBuildingPhase
import org.jetbrains.kotlin.config.CompilerConfiguration
import org.jetbrains.kotlin.config.Services
import dev.kjs.backend.Backend
import org.jetbrains.kotlin.ir.IrBuiltIns
import org.jetbrains.kotlin.ir.IrElement
import org.jetbrains.kotlin.ir.functionWithContinuations
import org.jetbrains.kotlin.ir.backend.js.*
import org.jetbrains.kotlin.ir.backend.js.ic.*
import org.jetbrains.kotlin.ir.backend.js.transformers.irToJs.*
import org.jetbrains.kotlin.ir.backend.js.utils.serialization.deserializeJsIrProgramFragment
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.declarations.impl.IrModuleFragmentImpl
import org.jetbrains.kotlin.ir.expressions.IrExpressionBody
import org.jetbrains.kotlin.ir.expressions.IrAnnotation
import org.jetbrains.kotlin.ir.expressions.IrDeclarationReference
import org.jetbrains.kotlin.ir.symbols.IrSymbol
import org.jetbrains.kotlin.ir.util.IdSignature
import org.jetbrains.kotlin.ir.util.SymbolTable
import org.jetbrains.kotlin.ir.visitors.IrVisitorVoid
import org.jetbrains.kotlin.ir.visitors.acceptChildrenVoid
import org.jetbrains.kotlin.js.config.*
import org.jetbrains.kotlin.library.components.irOrFail
import org.jetbrains.kotlin.library.SerializedIrFile
import org.jetbrains.kotlin.library.impl.klibIrComponentFromFiles
import org.jetbrains.kotlin.library.loader.KlibLoader
import org.jetbrains.kotlin.protobuf.ExtensionRegistryLite

private typealias Context = PlatformDependentICContext<JsModuleArtifact, JsSrcFileArtifact, JsIrProgramFragments, JsIrBackendContext>

internal class MissingDependency(val signature: IdSignature) : IllegalStateException("Missing external symbol $signature")

// Kotlin 2.5.0 JS IC normally discards the linker graph after producing the
// fragments. Intercept the real IC pipeline at the last pre-lowering boundary.
// A Resident belongs to a single compiler process and a single set of KLIBs.
internal class Resident(
    private val fileIndex: File? = null,
    private val granularity: JsGenerationGranularity = if (fileIndex != null) JsGenerationGranularity.PER_FILE else JsGenerationGranularity.PER_MODULE,
    private val mode: String = "prime",
    private val delegate: JsICContext = JsICContext(granularity)
) : Context by delegate {
    // A link driver retains the pre-lowering recipes of this session's KLIBs.
    private val driver by lazy { Backend.create() }
    private var fileEmitter: FileEmitter? = null
    var emitted: List<String> = emptyList()
        private set
    var deleted: List<String> = emptyList()
        private set
    private val fileSymbols = mutableMapOf<String,MutableSet<IdSignature>>()
    private lateinit var backend: JsIrBackendContext
    private val symbols = mutableMapOf<IdSignature, IrSymbol>()
    private class CallInfo(val defaults: Map<Int, IrExpressionBody>, val suspendAnnotations: List<IrAnnotation>?)
    private val calls = mutableMapOf<IrFunction, CallInfo>()

    private fun IrFunction.callInfo(): CallInfo? {
        val defaults = parameters.mapIndexedNotNull { i, p -> p.defaultValue?.let { i to it } }.toMap()
        val original = if (this is IrSimpleFunction && isSuspend) annotations else null
        return if (defaults.isEmpty() && original == null) null else CallInfo(defaults, original)
    }

    private val inherited = mutableSetOf<IdSignature>()
    private val artifacts = mutableListOf<JsModuleArtifact>()
    private val archived = mutableMapOf<JsSrcFileArtifact, JsSrcFileArtifact>()
    private val changes = mutableMapOf<String, ByteArray>()
    val symbolCount get() = symbols.size
    val moduleCount get() = artifacts.size

    override fun createCompiler(mainModule: IrModuleFragment, irBuiltIns: IrBuiltIns, configuration: CompilerConfiguration,
                                context: JsIrBackendContext): IrCompilerICInterface<JsIrProgramFragments> {
        backend = context
        val compiler = driver.compiler(mainModule,context,granularity,mode)
        return IrCompilerICInterface { modules, dirty ->
            val collect = object : IrVisitorVoid() {
                private var path: String? = null
                override fun visitFile(declaration: IrFile) {
                    path = declaration.fileEntry.name.takeIf { declaration.module === mainModule }
                    declaration.acceptChildrenVoid(this)
                    path = null
                }
                override fun visitElement(element: IrElement) = element.acceptChildrenVoid(this)
                override fun visitDeclarationReference(expression: IrDeclarationReference) {
                    val symbol = expression.symbol
                    symbol.signature?.let { if (it.isPubliclyVisible && symbol.isBound) symbols.putIfAbsent(it, symbol) }
                    expression.acceptChildrenVoid(this)
                }
                override fun visitDeclaration(declaration: IrDeclarationBase) {
                    val symbol = declaration.symbol
                    symbol.signature?.let { id -> if (id.isPubliclyVisible) {
                        symbols[id] = symbol
                        path?.let { fileSymbols.getOrPut(it) { mutableSetOf() } += id }
                    } }
                    if (declaration is IrOverridableDeclaration<*> && declaration.isFakeOverride)
                        symbol.signature?.let { inherited.add(it) }
                    if (declaration is IrFunction) declaration.callInfo()?.let { calls[declaration] = it }
                    declaration.acceptChildrenVoid(this)
                }
            }
            modules.forEach { it.acceptChildrenVoid(collect) }
            compiler.compile(modules, dirty)
        }
    }

    override fun createSrcFileArtifact(srcFilePath: String, fragments: JsIrProgramFragments?, astArtifact: File?): JsSrcFileArtifact {
        val actual = JsSrcFileArtifact(srcFilePath, fragments, astArtifact)
        archived[actual] = JsSrcFileArtifact(srcFilePath, null, astArtifact)
        return actual
    }

    override fun createModuleArtifact(moduleName: String, fileArtifacts: List<JsSrcFileArtifact>, artifactsDir: File?,
                                      forceRebuild: Boolean, externalModuleName: String?): JsModuleArtifact {
        // FileEmitter relinks the entry in JS module order. Start with the
        // same order on a cold link. A physical move inside the Kotlin package
        // must not change the evaluation order of re-exported modules.
        val ordered = if (granularity == JsGenerationGranularity.PER_FILE &&
            moduleName.removeSurrounding("<",">") == System.getProperty("kjs.linkModule")) {
            val naming = ModuleFragmentToExternalName(emptyMap())
            fileArtifacts.map { file ->
                val part = checkNotNull(file.loadIrFragments()).mainFragment
                naming.getExternalNameFor(part.name,part.packageFqn,externalModuleName ?: moduleName) to file
            }.sortedBy { it.first }.map { it.second }
        } else fileArtifacts
        artifacts.add(JsModuleArtifact(moduleName, ordered.map { archived.getValue(it) }, artifactsDir, false, externalModuleName))
        return delegate.createModuleArtifact(moduleName, ordered, artifactsDir, forceRebuild, externalModuleName)
    }

    fun prime(js: K2JSCompiler, args: K2JSCompilerArguments, messages: MessageCollector) {
        val phase = object : WebIncrementalCachePreparationPipelinePhase<JsModuleArtifact, Resident>("RetainJsIR") {
            override fun createIcContext(configuration: CompilerConfiguration, artifactConfiguration: WebArtifactConfiguration) = this@Resident
        }
        val pipeline = object : WebCliPipeline<K2JSCompilerArguments>(js.defaultPerformanceManager) {
            override val webConfigurationPhase = JsConfigurationPhase
            override fun createCodeGenerationPhase(arguments: K2JSCompilerArguments) =
                JsConfigurationPhase then phase then JsIncrementalBuildingPhase
        }
        check(pipeline.execute(args, Services.EMPTY, messages) == ExitCode.OK)
        archived.clear()
        if (fileIndex != null) fileEmitter = FileEmitter(backend.configuration, artifacts, fileIndex)
    }

    private fun forget(paths: Set<String>) {
        for (path in paths) for (id in fileSymbols.remove(path).orEmpty()) {
            (symbols.remove(id)?.owner as? IrFunction)?.let(calls::remove)
            inherited.remove(id)
        }
    }

    // 公共源集单独增量降低时，外部 expect 引用仍携带声明标记。只复用同次完整链接
    // 已验证的 JS 实现，包、名称、签名 ID 及其余标记必须完全一致。找不到则整图重建。
    private fun platformSymbol(signature: IdSignature): IrSymbol? {
        val key = signature as? IdSignature.CommonSignature ?: return null
        val expectFlag = IdSignature.Flags.IS_EXPECT
        if (!expectFlag.decode(key.mask)) return null
        val actual = IdSignature.CommonSignature(key.packageFqName, key.declarationFqName, key.id,
            key.mask and expectFlag.encode(true).inv(), key.description)
        return symbols[actual]
    }

    fun refresh(klib: File, changed: Set<String>, fragments: List<SerializedIrFile>?, exports: Set<String>,
                removed: Set<String>): List<Long> {
        val before = System.nanoTime()
        if (changed.isEmpty()) {
            val emitter = checkNotNull(fileEmitter)
            emitted = emitter.update(emptyMap(),exports,removed)
            deleted = emitter.deleted
            forget(removed)
            return listOf(0L,0L,(System.nanoTime()-before)/1_000_000)
        }
        // Only the dirty file is needed. Keep the module identity and ABI from
        // the original library when the frontend supplied an in-memory fragment.
        val library = if (fragments != null) checkNotNull(backend.irModule.kotlinLibrary)
            else KlibLoader { libraryPaths(listOf(klib.absolutePath)) }.load().librariesStdlibFirst.single()
        val ir = if (fragments != null) klibIrComponentFromFiles(fragments) else library.irOrFail
        val factory = backend.irFactory
        val table = SymbolTable(null, factory)
        val module = IrModuleFragmentImpl(backend.irModule.descriptor)
        module.kotlinLibrary = library
        val interner = IrInterningService()
        val referenced = mutableSetOf<IrFunction>()
        val lifted = mutableSetOf<IrClass>()
        // A deserialized call can target a fake override whose parameter
        // defaults live on the original function in a dependency.
        fun reference(fn: IrFunction) {
            if (!referenced.add(fn) || fn !is IrSimpleFunction) return
            for (base in fn.overriddenSymbols) if (base.isBound) reference(base.owner)
        }
        val entries = FileEntryDeserializer(interner)
        val owners = mutableMapOf<IdSignature,IrSymbolDeserializer>()
        val freshSymbols = mutableMapOf<String,MutableMap<IdSignature,IrSymbol>>()
        val freshCalls = mutableMapOf<IrFunction, CallInfo>()
        val freshInherited = mutableSetOf<IdSignature>()
        val files = (factory.stageController as WholeWorldStageController).withInitialIr {
            // Register the entire dirty group before reading any bodies.
            // A caller may precede the declaration, including in cycles.
            val registered = (0 until ir.irFileCount).mapNotNull { i ->
                val proto = ProtoFile.parseFrom(ir.irFile(i).codedInputStream, ExtensionRegistryLite.getEmptyRegistry())
                val reader = IrLibraryFileFromBytes(IrKlibBytesSource(ir, i))
                val f = reader.createFile(module, proto, entries)
                if (f.fileEntry.name !in changed) return@mapNotNull null
                module.files.add(f)
                val local = IrSymbolDeserializer(table, reader, f.symbol, {}, interner,
                    deserializedSymbolPostProcessor = { s, sig, owner ->
                        if (sig.isLocal) s.privateSignature = IdSignature.CompositeSignature(IdSignature.FileSignature(owner), sig)
                        s
                    }) { signature, kind ->
                    val owner = owners[signature.topLevelSignature()]
                    if (signature !in inherited && owner != null)
                        owner.deserializeSymbolWithOwnerInCurrentFile(signature, kind)
                    else (symbols[signature] ?: platformSymbol(signature) ?: throw MissingDependency(signature)).also {
                        (it.owner as? IrFunction)?.let(::reference)
                        (it.owner as? IrClass)?.let { klass ->
                            if (klass.isCompanion && klass.parent is IrFile) lifted.add(klass)
                        }
                    }
                }
                val declarations = IrDeclarationDeserializer(backend.irBuiltIns.unitType, backend.irBuiltIns.nothingType, table, factory,
                    reader, f, IrDeserializationSettings(), local, { _, _ -> }, { true }, null, interner, entries)
                val source = IrFileDeserializerImpl(f, reader, proto, local, declarations)
                for (id in source.reversedSignatureIndex.keys) owners[id] = local
                source to proto.explicitlyExportedToCompilerList
            }
            check(registered.size == changed.size) { "Missing dirty IR input" }
            val sources = registered.map { (source, exported) ->
                source.deserializeFileImplicitDataIfFirstUse()
                // Match FileDeserializationStateImpl: the linker enqueues
                // compiler exports first, then the remaining declarations.
                // This order also determines JS module first-use order.
                val ids = source.reversedSignatureIndex.keys
                val order = if (exported.isEmpty()) ids else {
                    val symbols = source.symbolDeserializer
                    exported.mapTo(linkedSetOf()) { encoded ->
                        val data = symbols.parseSymbolData(encoded)
                        symbols.deserializeIdSignature(data.signatureId).topLevelSignature()
                    }.apply { addAll(ids) }
                }
                order.forEach { source.deserializeDeclaration(it) }
                source
            }
            // Fake overrides are synthesized by the initial linker and are
            // absent from a single serialized source fragment. Retain their
            // bound symbols while the owning class survives, even on a move.
            // Supertype/layout changes go through a fresh link in SourceAbi.
            val paths = sources.associate { it.symbolDeserializer to it.file.fileEntry.name }
            for (path in changed + removed) for (id in fileSymbols[path].orEmpty()) {
                if (id !in inherited) continue
                val owner = owners[id.topLevelSignature()] ?: continue
                val symbol = symbols.getValue(id)
                freshSymbols.getOrPut(paths.getValue(owner)) { mutableMapOf() }[id] = symbol
                freshInherited.add(id)
                (symbol.owner as? IrFunction)?.let { fn -> calls[fn]?.let { freshCalls[fn] = it } }
            }
            if (fileEmitter != null) for (source in sources) {
                val next = freshSymbols.getOrPut(source.file.fileEntry.name) { mutableMapOf() }
                source.file.acceptChildrenVoid(object : IrVisitorVoid() {
                    override fun visitElement(element: IrElement) = element.acceptChildrenVoid(this)
                    override fun visitDeclaration(declaration: IrDeclarationBase) {
                        val id = declaration.symbol.signature
                        if (id != null && id.isPubliclyVisible) {
                            next[id] = declaration.symbol
                            if (declaration is IrOverridableDeclaration<*> && declaration.isFakeOverride) freshInherited.add(id)
                            if (declaration is IrFunction) declaration.callInfo()?.let { freshCalls[declaration] = it }
                        }
                        declaration.acceptChildrenVoid(this)
                    }
                })
            }
            sources.map { it.file }
        }
        val loaded = System.nanoTime()
        // JS default-argument lowering removes default values. Expose their
        // presence to the injector for this round and always undo it afterwards.
        val restored = mutableListOf<IrValueParameter>()
        val hidden = mutableMapOf<IrFunction, List<IrAnnotation>>()
        val generated = try {
            // 已经由 JS 后端提升到文件级的伴生对象不再嵌套于类中，避免按嵌套的原生类型伴生对象重复降级。
            for (klass in lifted) klass.isCompanion = false
            for (fn in referenced) {
                val saved = calls[fn] ?: continue
                // JS hides an exported suspend function after building its
                // bridge. A new caller must still dispatch via that bridge.
                if (saved.suspendAnnotations != null && fn.annotations !== saved.suspendAnnotations) {
                    hidden[fn] = fn.annotations
                    fn.annotations = saved.suspendAnnotations
                }
                if (saved.defaults.isEmpty()) continue
                // Suspend calls are retargeted before default injection. The
                // cached stub keeps the original slots and appends Continuation.
                val stub = (fn as? IrSimpleFunction)?.functionWithContinuations
                for (target in listOfNotNull(fn, stub)) for ((i, value) in saved.defaults) {
                    val param = target.parameters[i]
                    if (param.defaultValue == null) {
                        param.defaultValue = value
                        restored.add(param)
                    }
                }
            }
            val compiler = driver.compiler(module,backend,granularity,"update")
            compiler.compile(listOf(module),files).map { it() }
        } finally {
            for (klass in lifted) klass.isCompanion = true
            for ((fn, annotations) in hidden) fn.annotations = annotations
            restored.forEach { it.defaultValue = null }
        }
        val lowered = System.nanoTime()
        check(generated.size == files.size)
        fileEmitter?.let {
            emitted = it.update(files.map { f -> f.fileEntry.name }.zip(generated).toMap(),exports,removed)
            deleted = it.deleted
            forget(changed + removed)
            inherited.addAll(freshInherited)
            for ((path,functions) in freshSymbols) {
                symbols.putAll(functions)
                fileSymbols[path] = functions.keys.toMutableSet()
            }
            calls.putAll(freshCalls)
            return listOf(loaded - before, lowered - loaded, System.nanoTime() - lowered).map { it / 1_000_000 }
        }
        val main = artifacts.last()
        val path = changed.single()
        check(main.fileArtifacts.any { it.srcFilePath == path })
        // The JS cross-module resolver mutates ASTs during assembly. Keep only
        // pristine serialized overrides, one per touched file since priming.
        changes[path] = ByteArrayOutputStream().also { generated.single().serialize(it) }.toByteArray()
        val fresh = JsModuleArtifact(backend.irModule.name.asString(), main.fileArtifacts.map { original ->
            val path = original.srcFilePath
            changes[path]?.let { JsSrcFileArtifact(path, deserializeJsIrProgramFragment(it)) } ?: original
        },
            null, true, main.moduleExternalName)
        val config = backend.configuration
        val producer = JsExecutableProducer(config.artifactConfigurations.single(), SourceMapsInfo.from(config), artifacts.dropLast(1) + fresh)
        producer.buildExecutable(false).compilationOut.writeAll()
        return listOf(loaded - before, lowered - loaded, System.nanoTime() - lowered).map { it / 1_000_000 }
    }
}
