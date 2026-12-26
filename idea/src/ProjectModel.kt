package dev.kjs.query

import com.intellij.facet.FacetManager
import com.intellij.openapi.module.Module
import com.intellij.openapi.module.ModuleManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ModuleRootManager
import com.intellij.openapi.roots.ModuleOrderEntry
import com.intellij.openapi.roots.OrderRootType
import com.intellij.openapi.roots.impl.libraries.LibraryEx
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.openapi.vfs.VirtualFile
import org.jetbrains.jps.model.java.JavaSourceRootProperties
import org.jetbrains.jps.model.java.JavaSourceRootType
import org.jetbrains.kotlin.cli.common.arguments.K2JSCompilerArguments
import org.jetbrains.kotlin.idea.base.platforms.KotlinJavaScriptLibraryKind
import org.jetbrains.kotlin.idea.facet.KotlinFacet
import org.jetbrains.kotlin.idea.facet.KotlinFacetType
import org.jetbrains.kotlin.platform.js.JsPlatforms
import java.io.File

internal const val PREFIX = "kjs / "
internal const val OWNED_MODULE = "kjs.createdEnvironment"

internal data class IdeaModel(
    val root: VirtualFile,
    val runtime: ProjectRuntime,
    val name: String,
    val sources: List<VirtualFile>,
    val libraries: List<File>,
    val processors: List<File>,
    val compilerPlugins: List<File>,
    val manifests: List<File>,
    val bodyProperty: String?,
    val bodyFactory: String?,
    val inputs: List<File>,
    val kotlinFiles: List<File>,
    val options: Map<String, String>,
    val friends: List<String>,
    val dependencyNames: List<String>,
    val excluded: List<File>,
    val outputDir: File? = null
) {
    val npmFiles = (manifests + libraries + processors + compilerPlugins).distinct()

    fun link(module: Module, modules: Map<String, Module>, previous: IdeaModel?) {
        val dependencies = dependencyNames.map { modules.getValue(it) }
        val settings = checkNotNull(KotlinFacet.get(module)).configuration.settings
        settings.additionalVisibleModuleNames = friends.mapNotNull { modules[it]?.name }.toSet()
        settings.updateMergedArguments()
        val roots = ModuleRootManager.getInstance(module).modifiableModel
        try {
            for (entry in roots.orderEntries.filterIsInstance<ModuleOrderEntry>()) {
                if (entry.module !in dependencies && previous?.dependencyNames.orEmpty().any {
                    entry.moduleName == "kjs.$it" || entry.moduleName == it
                }) roots.removeOrderEntry(entry)
            }
            for (dep in dependencies) {
                if (roots.orderEntries.filterIsInstance<ModuleOrderEntry>().none { it.module == dep }) {
                    roots.addModuleOrderEntry(dep)
                }
            }
            if (roots.isChanged) roots.commit()
        } finally {
            if (!roots.isDisposed) roots.dispose()
        }
    }

    // Called under one IDE write action. Use an existing directory module and
    // preserve unrelated source roots, facets, SDKs and user libraries.
    fun install(project: Project, primary: Boolean, previous: IdeaModel?): Module {
        val manager = ModuleManager.getInstance(project)
        val label = if (primary) name else "kjs.$name"
        val module = manager.modules.firstOrNull { m ->
            if (primary) root in ModuleRootManager.getInstance(m).contentRoots else m.name == label
        } ?: manager.newModule(root.toNioPath().resolve(".idea/$label.iml"), "JAVA_MODULE").also {
            if (!primary) it.setOption(OWNED_MODULE,name)
        }
        val facets = FacetManager.getInstance(module)
        val current = KotlinFacet.get(module)
        require(current == null || current.configuration.settings.targetPlatform == JsPlatforms.defaultJsPlatform) {
            "Existing Kotlin facet is not Kotlin/JS. Open the kjs application directory on its own."
        }
        val facet = current ?: facets.createFacet(KotlinFacetType.INSTANCE, "Kotlin", null)
        facet.configuration.settings.apply {
            useProjectSettings = false
            targetPlatform = JsPlatforms.defaultJsPlatform
            compilerArguments = K2JSCompilerArguments().also {
                it.moduleKind = options["moduleKind"] ?: "es"
                it.target = options["target"] ?: "es2015"
                it.allowExportingSuspendLambdas = options["suspendLambdas"]!="false"
                it.languageVersion = options["languageVersion"]
                it.apiVersion = options["apiVersion"]
                it.sourceMap = options["sourceMap"] == "true"
                it.friendModules = libraries.filter { f -> f.nameWithoutExtension in friends }.joinToString(File.pathSeparator) { f -> f.path }
            }
            updateMergedArguments()
        }
        if (current == null) facets.createModifiableModel().apply { addFacet(facet); commit() }
        val model = ModuleRootManager.getInstance(module).modifiableModel
        try {
            for (entry in model.contentEntries) {
                for (folder in entry.sourceFolders) {
                    if (folder.file !in sources && (folder.file in previous?.sources.orEmpty() ||
                        folder.url.startsWith(root.url + "/.kjs-idea/"))) entry.removeSourceFolder(folder)
                }
            }
            val base = if (primary) model.contentEntries.firstOrNull { it.file == root } ?: model.addContentEntry(root) else null
            for ((index, src) in sources.withIndex()) {
                val content = base ?: model.contentEntries.firstOrNull { it.file == src } ?: model.addContentEntry(src)
                if (content.sourceFolders.none { it.url == src.url }) {
                    content.addSourceFolder(src, JavaSourceRootType.SOURCE, JavaSourceRootProperties("", index == sources.lastIndex))
                }
            }
            if (base != null) for (dir in listOf(".kjs", "dist", "node_modules")) {
                val url = root.url + "/" + dir
                if (url !in base.excludeFolderUrls) base.addExcludeFolder(url)
            }
            for (entry in model.contentEntries) {
                val files = excluded.map { VfsUtil.pathToUrl(it.path) }.filter { it.startsWith(entry.url + "/") }
                for (file in previous?.excluded.orEmpty()) {
                    val url = VfsUtil.pathToUrl(file.path)
                    if (url !in files && url in entry.excludeFolderUrls) entry.removeExcludeFolder(url)
                }
                for (url in files) if (url !in entry.excludeFolderUrls) entry.addExcludeFolder(url)
            }
            val table = model.moduleLibraryTable
            val labels = libraries.groupingBy { it.nameWithoutExtension }.eachCount()
            val wanted = libraries.associate {
                val label = if (labels[it.nameWithoutExtension] == 1) it.nameWithoutExtension else it.path
                PREFIX + label to VfsUtil.getUrlForLibraryRoot(it)
            }
            for (lib in table.libraries) {
                val key = lib.name ?: continue
                if (key.startsWith(PREFIX) && (key !in wanted || lib.getUrls(OrderRootType.CLASSES).singleOrNull() != wanted[key]
                            || (lib as? LibraryEx)?.kind != KotlinJavaScriptLibraryKind)) table.removeLibrary(lib)
            }
            for ((label, url) in wanted) {
                if (table.getLibraryByName(label) != null) continue
                val lib = table.createLibrary(label)
                (lib.modifiableModel as LibraryEx.ModifiableModelEx).apply {
                    kind = KotlinJavaScriptLibraryKind
                    addRoot(url, OrderRootType.CLASSES)
                    commit()
                }
            }
            if (model.isChanged) model.commit()
        } finally {
            if (!model.isDisposed) model.dispose()
        }
        return module
    }
}
