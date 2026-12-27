package dev.kjs.query

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.execution.configurations.PathEnvironmentVariableUtil
import com.intellij.openapi.project.Project
import java.io.File

private const val TOOL = "@evil-kt/kjs"

internal fun manifest(root: File): JsonObject = File(root, "package.json").reader().use {
    JsonParser.parseReader(it).asJsonObject
}

// The npm version identifies the installation. The bridge protocol and type
// model determine compatibility, independently of the installed IDE plugin.
internal data class ProjectRuntime(
    val version: String,
    val home: File,
    val node: String,
    val compatibility: Compatibility,
    private val requirements:JsonObject?,
    val nodeVersion: String? = null,
    val language: LanguageBundle? = null
) {
    val protocol get() = compatibility.protocol
    val bridge get() = File(home,"tool/idea.mjs")

    fun verify(data: JsonObject): ProjectRuntime {
        val model=data["projection"].stringValue()
        if (model!="ts-view-2")
            compatibility.reject("项目返回的投影模型为 ${model ?: "missing"}，插件支持 ts-view-2。")
        val cli = data["cli"]?.takeIf { it.isJsonObject }?.asJsonObject
        if (protocol == null && cli == null) return this
        if (cli==null || cli["protocol"]?.toString()!=protocol?.toString() || cli["version"].stringValue()!=version)
            compatibility.reject("项目 CLI 版本或桥接协议与已安装的包不一致，请重新同步。")
        if (requirements!=null) compatibility.checkReply(requirements,cli)
        if (cli["language"].stringValue()!=language?.sha256)
            compatibility.reject("导入期间语言包已变化，请重新同步。")
        return copy(nodeVersion = cli["node"].stringValue())
    }
}

internal fun cliCandidates(root:File, pkg:JsonObject): List<File> {
    val sections=listOf("dependencies","devDependencies","optionalDependencies")
        .mapNotNull { pkg.getAsJsonObject(it) }
    val id=listOf(TOOL,"kjs").firstOrNull { name -> sections.any { it.has(name) } }
        ?: error("Declare $TOOL in package.json and install the project dependencies.")
    return generateSequence(root) { it.parentFile }
        .filterNot { it.name == "node_modules" }.map { File(it, "node_modules/$id") }.toList()
}

internal fun resolveRuntime(candidates:List<File>, host:IdeaHost, node:()->String, previous: ProjectRuntime? = null):ProjectRuntime {
    val location=candidates.firstOrNull { File(it,"package.json").isFile }
        ?: error("Install $TOOL with your project package manager, then use Tools → Sync kjs Project.")
    val home=location.canonicalFile
    val pkg=manifest(home)
    // Older starters installed the CLI under an unscoped alias.
    check(pkg["name"]?.asString==TOOL ||
        location.name=="kjs" && pkg["name"]?.asString=="kjs" &&
        pkg.getAsJsonObject("repository")?.get("url")?.asString=="git+https://github.com/evil-kt/kjs.git") {
        "Expected $TOOL at $location. Check the project's installed dependencies."
    }
    val version=pkg["version"].stringValue()?.takeIf { it.isNotBlank() } ?: error("Missing $TOOL version at $location")
    val compatibility=negotiate(host,version,pkg)
    check(File(home,"tool/idea.mjs").isFile) { "Missing IDEA bridge in $TOOL@$version. Reinstall the project dependencies." }
    val spec=pkg.getAsJsonObject("kjsIdea")
    val language=if (spec?.has("language")==true) LanguageBundle.load(home,version,
        previous?.takeIf { it.version==version && it.home==home }?.language) else null
    return ProjectRuntime(version,home,node(),compatibility,spec,language=language)
}

// Called on the sync worker only after the project is trusted. The optional
// JavaScript service has access to the project's configured local interpreter.
internal fun Project.kjsNode():String =
    System.getenv("KJS_NODE")?.takeIf { it.isNotBlank() }
        ?: getService(TypeScriptHost::class.java)?.localNode()
        ?: PathEnvironmentVariableUtil.findInPath("node")?.absolutePath
        ?: error("Node.js 22.14+ not found. Select a local Node.js interpreter in IDEA or set KJS_NODE, then sync the project.")
