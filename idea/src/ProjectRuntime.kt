package dev.kjs.query

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.execution.configurations.PathEnvironmentVariableUtil
import com.intellij.openapi.project.Project
import java.io.File

private const val TOOL = "@evil-kt/kjs"
private const val PROTOCOL = 1

internal fun manifest(root: File): JsonObject = File(root, "package.json").reader().use {
    JsonParser.parseReader(it).asJsonObject
}

// The npm version identifies the installation. The bridge protocol and type
// model determine compatibility, independently of the installed IDE plugin.
internal data class ProjectRuntime(
    val version: String,
    val home: File,
    val node: String,
    val protocol: Int?,
    val nodeVersion: String? = null,
    val language: LanguageBundle? = null
) {
    val bridge get() = File(home,"tool/idea.mjs")

    fun verify(data: JsonObject): ProjectRuntime {
        check(data["projection"]?.asString == "ts-view-2") {
            "The type model of $TOOL@$version is incompatible with this kjs plugin. Update the plugin or project dependency."
        }
        val cli = data.getAsJsonObject("cli")
        if (protocol == null && cli == null) return this
        check(cli != null && cli["protocol"]?.asInt == PROTOCOL && cli["version"]?.asString == version) {
            "$TOOL@$version changed during import or returned an incompatible IDEA bridge. Use Tools → Sync kjs Project."
        }
        check(cli["language"]?.asString==language?.sha256) {
            "The language runtime for $TOOL@$version changed during import. Use Tools → Sync kjs Project."
        }
        return copy(nodeVersion = cli["node"]?.asString)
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

internal fun resolveRuntime(candidates:List<File>, node:()->String, previous: ProjectRuntime? = null):ProjectRuntime {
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
    val version=pkg["version"]?.asString?.takeIf { it.isNotBlank() } ?: error("Missing $TOOL version at $location")
    val protocol=pkg.getAsJsonObject("kjsIdea")?.get("protocol")
    // The first published CLIs advertised only the type model, after startup.
    val legacy=protocol==null && version in setOf("0.0.1","0.0.2","0.0.3") && !pkg.has("kjsIdea")
    check(legacy || protocol?.toString()==PROTOCOL.toString()) {
        "Unsupported IDEA bridge for $TOOL@$version (protocol ${protocol ?: "missing"}). Update the kjs plugin or project dependency."
    }
    check(File(home,"tool/idea.mjs").isFile) { "Missing IDEA bridge in $TOOL@$version. Reinstall the project dependencies." }
    val abi=pkg.getAsJsonObject("kjsIdea")?.get("language")
    val language=when {
        abi==null && (legacy || version=="0.0.4") -> null
        abi?.toString()==LANGUAGE_ABI.toString() -> LanguageBundle.load(home,version,
            previous?.takeIf { it.version==version && it.home==home }?.language)
        else -> error("Unsupported kjs language ABI ${abi ?: "missing"} for $TOOL@$version. Update the kjs plugin or project dependency.")
    }
    return ProjectRuntime(version,home,node(),if (legacy) null else PROTOCOL,language=language)
}

// Called on the sync worker only after the project is trusted. The optional
// JavaScript service has access to the project's configured local interpreter.
internal fun Project.kjsNode():String =
    System.getenv("KJS_NODE")?.takeIf { it.isNotBlank() }
        ?: getService(TypeScriptHost::class.java)?.localNode()
        ?: PathEnvironmentVariableUtil.findInPath("node")?.absolutePath
        ?: error("Node.js 22.14+ not found. Select a local Node.js interpreter in IDEA or set KJS_NODE, then sync the project.")
