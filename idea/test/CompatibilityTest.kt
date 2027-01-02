package dev.kjs.query

import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.intellij.notification.NotificationType
import com.intellij.openapi.project.Project
import com.intellij.openapi.wm.StatusBarWidget

// Exercise both upgrade directions without having to install another IDE
// plugin. The live project test below also changes the actual npm manifest.
internal fun checkCompatibilityRules(spec:JsonObject) {
    val host=IdeaHost("0.0.9",setOf(LANGUAGE_FEATURE,LIVE_FEATURE,RENAME_FEATURE,EMBEDDED_FEATURE))
    fun config(edit:JsonObject.()->Unit) = spec.deepCopy().apply { getAsJsonObject("kjsIdea").edit() }
    fun reject(pkg:JsonObject, message:String):Compatibility {
        val error = runCatching { negotiate(host,"0.0.12",pkg) }.exceptionOrNull()
        check(error is IncompatibleProject && message in error.report.details()) { error.toString() }
        return error.report
    }
    val compatible=config { addProperty("minPluginVersion","0.0.5") }
    for (version in listOf("0.0.5","0.0.9","0.0.12")) {
        val result=negotiate(host,version,compatible)
        check(!result.degraded && !result.blocked && result.enabled==host.features)
    }
    val legacy=JsonObject().apply { add("kjsIdea",JsonObject().apply { addProperty("protocol",1) }) }
    check(negotiate(host,"0.0.4",legacy).protocol==1)
    check(negotiate(host,"0.0.3",JsonObject()).protocol==null)
    val minimum=reject(config { addProperty("minPluginVersion","0.0.10") },"0.0.10")
    check(minimum.download=="$RELEASES/download/v0.0.12/kjs-idea-0.0.12.zip")
    check(minimum.copy(version="../../bad").download==null)
    reject(config { addProperty("protocol",99) },"protocol 99")
    reject(config { addProperty("typeIR","unsupported-ir") },"unsupported-ir")
    reject(config { addProperty("language",999) },"ABI 999")
    reject(config { addProperty("minPluginVersion","0.0.beta") },"minPluginVersion")
    reject(config { getAsJsonObject("capabilities").getAsJsonArray("required").add("new-rules") },"new-rules")
    reject(config { getAsJsonObject("capabilities").getAsJsonArray("optional").add(LANGUAGE_FEATURE) },"capabilities")
    val limited=negotiate(host.copy(features=host.features-LIVE_FEATURE),"0.0.12",compatible)
    check(limited.degraded && limited.missing==setOf(LIVE_FEATURE) && RENAME_FEATURE in limited.enabled)
    check("JavaScript" in limited.details())
    val reply=JsonObject().apply {
        add("requirements",compatible.getAsJsonObject("kjsIdea"))
        add("capabilities",JsonArray().apply { limited.enabled.forEach { add(it) } })
    }
    limited.checkReply(compatible.getAsJsonObject("kjsIdea"),reply)
    reply.getAsJsonArray("capabilities").add(LIVE_FEATURE)
    check(runCatching { limited.checkReply(compatible.getAsJsonObject("kjsIdea"),reply) }
        .exceptionOrNull() is IncompatibleProject)
    println("[compatibility] numeric minimum, v1, v2, ABI, type IR, capability negotiation and response mismatch passed")
}

internal fun checkCompatibilityNotice(project:Project,sync:ProjectSync,blocked:Boolean) {
    val report=checkNotNull(sync.compatibility.status)
    val item=checkNotNull(sync.compatibility.notification)
    check(report.blocked==blocked && report.degraded!=blocked)
    check(item.type==if (blocked) NotificationType.ERROR else NotificationType.WARNING)
    check(report.version in item.content && report.host.version in item.content)
    val labels=item.actions.map { it.templatePresentation.text }
    check("查看详情" in labels)
    check(("忽略此版本" in labels)==!blocked && ("重新同步" in labels)==blocked)
    val factory=EnvironmentWidgetFactory()
    check(factory.isAvailable(project))
    val widget=factory.createWidget(project).getPresentation() as StatusBarWidget.TextPresentation
    check((if (blocked) "不兼容" else "部分功能不可用") in widget.getText())
    println("[compatibility] ${item.type} ${widget.getText()} $labels")
}
