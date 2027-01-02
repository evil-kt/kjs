package dev.kjs.query

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.intellij.ide.plugins.PluginManagerCore
import com.intellij.openapi.extensions.PluginId
import com.intellij.openapi.project.Project

internal const val LANGUAGE_FEATURE = "project-language-runtime"
internal const val EMBEDDED_FEATURE = "embedded-kotlin"
internal const val LIVE_FEATURE = "live-typescript"
internal const val RENAME_FEATURE = "cross-language-rename"
internal const val CURRENT_PROTOCOL = 2
internal const val RELEASES = "https://github.com/evil-kt/kjs/releases"

private val stable = Regex("""(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)""")
private val capability = Regex("[a-z][a-z0-9-]{0,79}")

// Published hosts use numeric major.minor.patch. CLI versions may also be
// development builds; never use an arbitrary manifest string as a URL.
private fun atLeast(version:String, minimum:String):Boolean {
    if (!stable.matches(version) || !stable.matches(minimum)) return false
    for ((a,b) in version.split('.').zip(minimum.split('.'))) {
        val comparison = compareValuesBy(a,b,{ it.length },{ it })
        if (comparison!=0) return comparison>0
    }
    return true
}

internal data class IdeaHost(val version:String, val features:Set<String>) {
    companion object {
        fun installed(project:Project):IdeaHost {
            val plugin=checkNotNull(PluginManagerCore.getPlugin(PluginId.getId("com.evil-kt.kjs.idea")))
            return IdeaHost(checkNotNull(plugin.version), buildSet {
                add(LANGUAGE_FEATURE)
                add(RENAME_FEATURE)
                add(EMBEDDED_FEATURE)
                if (project.getService(TypeScriptHost::class.java)!=null) add(LIVE_FEATURE)
            })
        }
    }
}

internal data class Compatibility(
    val host:IdeaHost,
    val version:String,
    val protocol:Int?,
    val minimum:String?,
    val enabled:Set<String>,
    val missing:Set<String>,
    val problems:List<String>
) {
    val blocked get() = problems.isNotEmpty()
    val degraded get() = !blocked && missing.isNotEmpty()
    val title get() = when {
        blocked -> "kjs 插件与当前工程不兼容"
        degraded -> "部分 kjs 开发功能不可用"
        else -> "kjs 插件与当前工程兼容"
    }
    val versions get() = "IDEA 插件 ${host.version} · 项目 kjs $version" +
        (minimum?.let { " · 最低插件版本 $it" } ?: "")
    val download: String? get() = version.takeIf {
        stable.matches(it) && !atLeast(host.version,it) && (minimum==null || atLeast(it,minimum))
    }?.let { "$RELEASES/download/v$it/kjs-idea-$it.zip" }
    val ignoreKey get() = listOf(version,host.version,missing.sorted().joinToString(",")).joinToString("|")

    fun details():String = buildList {
        add(versions)
        addAll(problems)
        if (missing.isNotEmpty()) {
            val labels=missing.sorted().map { when (it) {
                EMBEDDED_FEATURE -> "嵌入式 Kotlin 文档"
                LIVE_FEATURE -> "未保存的 Kotlin 改动实时同步至 TypeScript"
                RENAME_FEATURE -> "跨语言重命名"
                else -> it
            } }
            add("当前无法使用"+labels.joinToString("、")+"。")
        }
        if (degraded) add("Kotlin 补全和检查仍可使用。")
        if (LIVE_FEATURE !in host.features && (LIVE_FEATURE in missing || problems.any { LIVE_FEATURE in it }))
            add("请在 IDEA 中启用 JavaScript 插件，然后重新同步。")
        if (blocked) add("本工程的 kjs 语言增强已停用。安装兼容的插件或调整项目依赖后重新同步。CLI 构建不受此设置影响。")
        else if (missing.any { it!=LIVE_FEATURE }) add("可选择更新插件以获得缺少的功能。")
    }.joinToString("\n")

    fun reject(reason:String):Nothing = throw IncompatibleProject(copy(problems=problems+reason))
}

internal class IncompatibleProject(val report:Compatibility) : IllegalStateException(report.details())

internal fun JsonElement?.stringValue() = this?.takeIf { it.isJsonPrimitive && it.asJsonPrimitive.isString }?.asString
private fun JsonElement?.featureSet():Set<String>? {
    if (this==null || !isJsonArray) return null
    val names=linkedSetOf<String>()
    for (raw in asJsonArray) {
        val id=raw.stringValue() ?: return null
        if (!capability.matches(id) || !names.add(id)) return null
    }
    return names
}

// Preflight runs before JAR loading and Node startup. Versions are a lower
// bound, not an equality check; only declared features are negotiated in v2.
internal fun negotiate(host:IdeaHost, version:String, pkg:JsonObject):Compatibility {
    val spec=pkg["kjsIdea"]?.takeIf { it.isJsonObject }?.asJsonObject
    val protocol=spec?.get("protocol")?.toString()
    val minimum=spec?.get("minPluginVersion").stringValue()
    val legacy=!pkg.has("kjsIdea") && version in setOf("0.0.1","0.0.2","0.0.3")
    val modern=protocol==CURRENT_PROTOCOL.toString()
    val errors=mutableListOf<String>()
    val abi=spec?.get("language")?.toString()
    if (!legacy && protocol!="1" && !modern)
        errors.add("项目要求 IDEA bridge protocol ${protocol ?: "missing"}，插件支持 1、$CURRENT_PROTOCOL。")
    if (modern || protocol=="1") {
        if (abi!=LANGUAGE_ABI.toString() && !(protocol=="1" && abi==null && version=="0.0.4"))
            errors.add("项目要求语言 ABI ${abi ?: "missing"}，插件支持 ABI $LANGUAGE_ABI。")
    }
    var enabled=if (abi==null) host.features-LANGUAGE_FEATURE else host.features
    var missing=emptySet<String>()
    if (modern) {
        val ir=spec?.get("typeIR").stringValue()
        if (ir!=TYPE_IR_VERSION) errors.add("项目要求类型 IR ${ir ?: "missing"}，插件支持 $TYPE_IR_VERSION。")
        if (minimum==null || !stable.matches(minimum)) errors.add("项目缺少有效的 minPluginVersion，请检查 CLI 安装。")
        else if (!atLeast(host.version,minimum)) errors.add("插件版本过低，请至少更新到 $minimum。")
        val features=spec?.get("capabilities")?.takeIf { it.isJsonObject }?.asJsonObject
        val required=features?.get("required").featureSet()
        val optional=features?.get("optional").featureSet()
        if (required==null || optional==null || LANGUAGE_FEATURE !in required || required.any { it in optional }) {
            errors.add("项目的 kjsIdea.capabilities 声明无效，请检查 CLI 安装。")
        } else {
            val unavailable=required-host.features
            if (unavailable.isNotEmpty()) errors.add("插件缺少必需能力 "+unavailable.sorted().joinToString(", ")+"。")
            missing=optional-host.features
            enabled=(required+optional).intersect(host.features)
        }
    }
    val result=Compatibility(host,version,protocol?.toIntOrNull(),minimum,enabled,missing,errors)
    if (result.blocked) throw IncompatibleProject(result)
    return result
}

internal fun Compatibility.checkReply(expected:JsonObject, cli:JsonObject) {
    if (protocol!=CURRENT_PROTOCOL) return
    if (cli["requirements"]!=expected || cli["capabilities"].featureSet()!=enabled)
        reject("项目的兼容性声明或已协商功能在导入期间发生变化，请检查项目依赖并重新同步。")
}
