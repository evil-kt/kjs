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
import org.jetbrains.kotlin.ir.IrBuiltIns
import org.jetbrains.kotlin.ir.IrElement
import org.jetbrains.kotlin.ir.backend.js.*
import org.jetbrains.kotlin.ir.backend.js.ic.*
import org.jetbrains.kotlin.ir.backend.js.transformers.irToJs.JsIrProgramFragments
import org.jetbrains.kotlin.ir.backend.js.utils.serialization.deserializeJsIrProgramFragment
import org.jetbrains.kotlin.ir.declarations.*
import org.jetbrains.kotlin.ir.declarations.impl.IrModuleFragmentImpl
import org.jetbrains.kotlin.ir.expressions.IrExpressionBody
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

// Kotlin 2.5.0 JS IC normally discards the linker graph after producing the
// fragments. Intercept the real IC pipeline at the last pre-lowering boundary.
// A Resident belongs to a single compiler process and a single set of KLIBs.
internal class Resident(private val delegate: JsICContext = JsICContext(JsGenerationGranularity.PER_MODULE)) : Context by delegate {
    private lateinit var backend: JsIrBackendContext
    private val symbols = mutableMapOf<IdSignature, IrSymbol>()
    private val defaults = mutableMapOf<IrFunction, Map<Int, IrExpressionBody>>()
    private val inherited = mutableSetOf<IdSignature>()
    private val artifacts = mutableListOf<JsModuleArtifact>()
    private val archived = mutableMapOf<JsSrcFileArtifact, JsSrcFileArtifact>()
    private val changes = mutableMapOf<String, ByteArray>()
    val symbolCount get() = symbols.size
    val moduleCount get() = artifacts.size

    override fun createCompiler(mainModule: IrModuleFragment, irBuiltIns: IrBuiltIns, configuration: CompilerConfiguration,
                                context: JsIrBackendContext): IrCompilerICInterface<JsIrProgramFragments> {
        backend = context
        val compiler = delegate.createCompiler(mainModule, irBuiltIns, configuration, context)
        return IrCompilerICInterface { modules, dirty ->
            val collect = object : IrVisitorVoid() {
                override fun visitElement(element: IrElement) = element.acceptChildrenVoid(this)
                override fun visitDeclarationReference(expression: IrDeclarationReference) {
                    val symbol = expression.symbol
                    symbol.signature?.let { if (it.isPubliclyVisible && symbol.isBound) symbols.putIfAbsent(it, symbol) }
                    expression.acceptChildrenVoid(this)
                }
                override fun visitDeclaration(declaration: IrDeclarationBase) {
                    val symbol = declaration.symbol
                    symbol.signature?.let { if (it.isPubliclyVisible) symbols[it] = symbol }
                    if (declaration is IrOverridableDeclaration<*> && declaration.isFakeOverride)
                        symbol.signature?.let { inherited.add(it) }
                    if (declaration is IrFunction) {
                        val values = declaration.parameters.mapIndexedNotNull { i, p -> p.defaultValue?.let { i to it } }.toMap()
                        if (values.isNotEmpty()) defaults[declaration] = values
                    }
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
        artifacts.add(JsModuleArtifact(moduleName, fileArtifacts.map { archived.getValue(it) }, artifactsDir, false, externalModuleName))
        return delegate.createModuleArtifact(moduleName, fileArtifacts, artifactsDir, forceRebuild, externalModuleName)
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
    }

    fun refresh(klib: File, changed: String, fragment: SerializedIrFile? = null): List<Long> {
        val before = System.nanoTime()
        // Only the dirty file is needed. Keep the module identity and ABI from
        // the original library when the frontend supplied an in-memory fragment.
        val library = if (fragment != null) checkNotNull(backend.irModule.kotlinLibrary)
            else KlibLoader { libraryPaths(listOf(klib.absolutePath)) }.load().librariesStdlibFirst.single()
        val ir = if (fragment != null) klibIrComponentFromFiles(listOf(fragment)) else library.irOrFail
        val factory = backend.irFactory
        val table = SymbolTable(null, factory)
        val module = IrModuleFragmentImpl(backend.irModule.descriptor)
        module.kotlinLibrary = library
        val interner = IrInterningService()
        val referenced = mutableSetOf<IrFunction>()
        val entries = FileEntryDeserializer(interner)
        val file = (factory.stageController as WholeWorldStageController).withInitialIr {
            (0 until ir.irFileCount).firstNotNullOf { i ->
                val proto = ProtoFile.parseFrom(ir.irFile(i).codedInputStream, ExtensionRegistryLite.getEmptyRegistry())
                val reader = IrLibraryFileFromBytes(IrKlibBytesSource(ir, i))
                val f = reader.createFile(module, proto, entries)
                if (f.fileEntry.name != changed) return@firstNotNullOf null
                module.files.add(f)
                lateinit var local: IrSymbolDeserializer
                lateinit var source: IrFileDeserializerImpl
                local = IrSymbolDeserializer(table, reader, f.symbol, {}, interner,
                    deserializedSymbolPostProcessor = { s, sig, owner ->
                        if (sig.isLocal) s.privateSignature = IdSignature.CompositeSignature(IdSignature.FileSignature(owner), sig)
                        s
                    }) { signature, kind ->
                    if (signature !in inherited && signature.topLevelSignature() in source.reversedSignatureIndex)
                        local.deserializeSymbolWithOwnerInCurrentFile(signature, kind)
                    else (symbols[signature] ?: error("Missing external symbol $signature")).also {
                        (it.owner as? IrFunction)?.let(referenced::add)
                    }
                }
                val declarations = IrDeclarationDeserializer(backend.irBuiltIns.unitType, backend.irBuiltIns.nothingType, table, factory,
                    reader, f, IrDeserializationSettings(), local, { _, _ -> }, { true }, null, interner, entries)
                source = IrFileDeserializerImpl(f, reader, proto, local, declarations)
                source.deserializeFileImplicitDataIfFirstUse()
                source.reversedSignatureIndex.keys.forEach { source.deserializeDeclaration(it) }
                f
            }
        }
        val loaded = System.nanoTime()
        // JS default-argument lowering removes default values. Expose their
        // presence to the injector for this round and always undo it afterwards.
        val restored = mutableListOf<IrValueParameter>()
        val fragments = try {
            for (fn in referenced) for ((i, value) in defaults[fn].orEmpty()) {
                val param = fn.parameters[i]
                if (param.defaultValue == null) {
                    param.defaultValue = value
                    restored.add(param)
                }
            }
            JsIrCompilerWithIC(module, backend, JsGenerationGranularity.PER_MODULE)
                .compile(listOf(module), listOf(file)).single().invoke()
        } finally {
            restored.forEach { it.defaultValue = null }
        }
        val lowered = System.nanoTime()
        val main = artifacts.last()
        check(main.fileArtifacts.any { it.srcFilePath == changed })
        // The JS cross-module resolver mutates ASTs during assembly. Keep only
        // pristine serialized overrides, one per touched file since priming.
        changes[changed] = ByteArrayOutputStream().also { fragments.serialize(it) }.toByteArray()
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
