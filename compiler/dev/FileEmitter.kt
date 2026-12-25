package dev.kjs.dev

import java.io.File
import java.io.ByteArrayOutputStream
import org.jetbrains.kotlin.ir.backend.js.utils.serialization.deserializeJsIrProgramFragment
import org.jetbrains.kotlin.config.CompilerConfiguration
import org.jetbrains.kotlin.ir.backend.js.SourceMapsInfo
import org.jetbrains.kotlin.ir.backend.js.ic.*
import org.jetbrains.kotlin.ir.backend.js.transformers.irToJs.*
import org.jetbrains.kotlin.ir.backend.js.tsexport.toTypeScript
import org.jetbrains.kotlin.js.config.*

// Keep module identities from the initial IC link. New files use the same
// compiler naming rules (including the resolved package and JS file name).
internal class FileEmitter(configuration: CompilerConfiguration, artifacts: List<JsModuleArtifact>, private val index: File) {
    private val config = configuration.artifactConfigurations.single()
    private val sourceMaps = SourceMapsInfo.from(configuration)
    private val headers = JsPerFileCache(config, artifacts).loadProgramHeadersFromCache()
    private val main = artifacts.last()
    private val naming = ModuleFragmentToExternalName(emptyMap())
    private val inputs = headers.filterIsInstance<JsPerFileCache.CachedFileInfo.MainFileCachedInfo>()
        .filter { it.moduleArtifact === main }
        .associate { it.fileArtifact.srcFilePath to it.jsIrHeader }.toMutableMap()
    private val adapters = headers.filterIsInstance<JsPerFileCache.CachedFileInfo.ExportFileCachedInfo>()
        .filter { it.moduleArtifact === main }
        .associate { it.fileArtifact.srcFilePath to it.jsIrHeader }.toMutableMap()
    private val proxies = headers.filterIsInstance<JsPerFileCache.CachedFileInfo.ModuleProxyFileCachedInfo>()
        .associateBy { it.jsIrHeader }
    private val archive = headers.filterIsInstance<JsPerFileCache.CachedFileInfo.MainFileCachedInfo>()
        .associate { it.jsIrHeader to it.fileArtifact }
    private val snapshots = mutableMapOf<JsIrModuleHeader,ByteArray>()
    private val initial = headers.map { it.jsIrHeader }
    private val base = initial.filter { it !in inputs.values && it !in adapters.values }
    private val overrides = mutableMapOf<JsIrModuleHeader,JsIrModuleHeader>()
    private var activeLinks = CrossModuleDependenciesResolver(config.moduleKind,initial).resolveCrossModuleDependencies()
    private val shared = System.getProperty("kjs.stdlibLayout") != null
    var deleted: List<String> = emptyList()
        private set

    private fun writeIndex() {
        index.writeText(inputs.entries.joinToString("\n") { (file,h) -> file + "\t" + h.externalModuleName + ".mjs" })
    }
    init {
        check(inputs.isNotEmpty()) { "Missing Kotlin file headers" }
        writeIndex()
    }

    private fun sameEdges(a: CrossModuleReferences, b: CrossModuleReferences): Boolean =
        a.exports == b.exports && a.imports.size == b.imports.size && a.imports.all { (key, value) ->
            val other = b.imports[key]
            other != null && value.exportedAs == other.exportedAs &&
                value.moduleExporter.externalName == other.moduleExporter.externalName
        } && a.transitiveExportFrom.map { it.externalName } == b.transitiveExportFrom.map { it.externalName } &&
            a.importsWithEffect.map { it.moduleExporter.externalName } == b.importsWithEffect.map { it.moduleExporter.externalName }

    private fun checked(name: String): String {
        check(name.startsWith(main.moduleExternalName+"/") &&
            name.split('/').none { it == ".." || it == "." || it.isEmpty() } && name.none { it in "\\\t\n\r" })
        return name
    }

    fun update(changes: Map<String,JsIrProgramFragments>, exports: Set<String>, removed: Set<String>): List<String> {
        val modules = linkedMapOf<JsIrModuleHeader,JsIrModule>()
        val replacements = mutableMapOf<JsIrModuleHeader,JsIrModuleHeader>()
        val pristine = mutableMapOf<JsIrModuleHeader,ByteArray>()
        val retired = linkedSetOf<JsIrModuleHeader>()
        val newInputs = inputs.toMutableMap()
        val newAdapters = adapters.toMutableMap()
        fun drop(file: String) {
            newInputs.remove(file)?.let(retired::add)
            newAdapters.remove(file)?.let(retired::add)
        }
        removed.forEach(::drop)
        var relink = removed.isNotEmpty()
        for ((file, fragments) in changes) {
            val part = fragments.mainFragment
            val name = checked(naming.getExternalNameFor(part.name,part.packageFqn,main.moduleExternalName))
            if (newInputs[file]?.externalModuleName != name) drop(file)
            val next = JsIrModule(name,name,listOf(part),null,if (part.hasEffect) main.moduleExternalName else null)
            val header = next.makeModuleHeader()
            val old = newInputs.getOrPut(file) { relink = true; header }
            val previous = overrides[old] ?: old
            // The order of external names also determines static import
            // order. Map equality alone misses a changed first use.
            if (previous.nameBindings != header.nameBindings || previous.definitions != header.definitions ||
                previous.externalNames.toList() != header.externalNames.toList() ||
                previous.importedWithEffectInModuleWithName != header.importedWithEffectInModuleWithName ||
                previous.optionalCrossModuleImports != header.optionalCrossModuleImports) relink = true
            // JS import initialization mutates the AST. Store pristine snapshots
            // for relinking importers whose Kotlin declarations are unchanged.
            pristine[old] = ByteArrayOutputStream().also { fragments.serialize(it) }.toByteArray()
            replacements[old] = header
            modules[old] = next
            if (file in exports || old === header) {
                val export = fragments.exportFragment
                if (export != null) {
                    val id = checked(naming.getExternalNameForExporterFile(part.name,part.packageFqn,main.moduleExternalName))
                    val exporter = JsIrModule(id,id,listOf(export),main.moduleExternalName,null)
                    val exportHeader = exporter.makeModuleHeader()
                    val adapter = newAdapters.getOrPut(file) { exportHeader }
                    replacements[adapter] = exportHeader
                    modules[adapter] = exporter
                } else newAdapters.remove(file)?.let(retired::add)
                relink = true
            }
        }
        val links = if (!relink) activeLinks else {
            // The module name survives a physical source move. Keep the root
            // export order stable when only the directory changes.
            val keys = base + newInputs.entries.sortedBy { it.value.externalModuleName }
                .flatMap { (path,key) -> listOfNotNull(key,newAdapters[path]) }
            val graph = keys.map { replacements[it] ?: overrides[it] ?: it }
            check((newInputs.values + newAdapters.values).map { it.externalModuleName }.distinct().size ==
                newInputs.size + newAdapters.size) { "Conflicting Kotlin JS file names" }
            val resolved = CrossModuleDependenciesResolver(config.moduleKind,graph).resolveCrossModuleDependencies()
            val next = keys.zip(graph).associate { (key,value) -> key to resolved.getValue(value) }
            for (old in keys) {
                if (old in modules || (shared && old.externalModuleName.startsWith("kotlin-kotlin-stdlib/"))) continue
                if (sameEdges(activeLinks.getValue(old), next.getValue(old))) continue
                val proxy = proxies[old]
                modules[old] = if (proxy != null) proxy.loadJsIrModule() else {
                    val data = snapshots[old]?.let { deserializeJsIrProgramFragment(it) }
                        ?: archive[old]?.loadIrFragments() ?: error("Changed non-source export in ${old.externalModuleName}")
                    JsIrModule(old.moduleName,old.externalModuleName,listOf(data.mainFragment),
                        old.reexportedInModuleWithName,old.importedWithEffectInModuleWithName)
                }
            }
            next
        }
        val written = modules.map { (old,next) ->
            val refs = links.getValue(old)
            refs.initJsImportsForModule(next)
            val proxy = proxies[old]?.moduleArtifact === main
            val name = if (proxy) config.outputName else old.externalModuleName
            val output = if (proxy) config else config.copy(moduleName = name,outputName = name)
            val code = generateSingleWrappedModuleBody(output,next.fragments,sourceMaps,false,refs,false)
            code.writeJsCode(output.outputJsFile(),output.outputSourceMapFile())
            if (old in newAdapters.values) {
                val definitions = checkNotNull(code.tsDefinitions)
                output.outputDtsFile().writeText(listOf(definitions).toTypeScript(name,config.moduleKind))
            }
            "$name.mjs"
        }
        val live = links.keys.mapTo(mutableSetOf()) { it.externalModuleName }
        deleted = retired.filter { it.externalModuleName !in live }.map { it.externalModuleName+".mjs" }
        for (path in deleted) {
            val file = File(config.outputDirectory,path)
            file.delete()
            File(file.path+".map").delete()
            File(file.path.removeSuffix(".mjs")+".d.mts").delete()
        }
        for (key in retired) { snapshots.remove(key); overrides.remove(key) }
        snapshots.putAll(pristine)
        overrides.putAll(replacements)
        activeLinks = links
        if (inputs != newInputs || adapters != newAdapters) {
            inputs.clear()
            inputs.putAll(newInputs)
            adapters.clear()
            adapters.putAll(newAdapters)
            writeIndex()
        }
        return written
    }
}
