package dev.kjs.query

import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.wm.StatusBarWidget
import com.intellij.openapi.wm.StatusBarWidgetFactory
import com.intellij.openapi.wm.WindowManager
import com.intellij.openapi.wm.impl.status.widget.StatusBarWidgetsManager
import com.intellij.util.Consumer
import java.awt.event.MouseEvent

private const val WIDGET_ID = "kjs.Environment"

internal fun chooseEnvironment(project:Project) {
    if (project.isDisposed || !TrustedProjects.isProjectTrusted(project)) return
    val sync = project.service<ProjectSync>()
    val choices = sync.variants.toTypedArray()
    if (choices.isEmpty()) return
    val index = Messages.showChooseDialog(project, "Select the analysis environment for overlapping sources",
        "kjs Environment", null, choices, sync.selectedEnvironment ?: choices.first())
    if (index in choices.indices) sync.selectEnvironment(choices[index])
}

internal fun updateEnvironmentWidget(project: Project) {
    if (project.isDisposed || ApplicationManager.getApplication().isHeadlessEnvironment) return
    project.service<StatusBarWidgetsManager>().updateWidget(EnvironmentWidgetFactory::class.java)
    WindowManager.getInstance().getStatusBar(project)?.updateWidget(WIDGET_ID)
}

class EnvironmentWidgetFactory : StatusBarWidgetFactory {
    override fun getId() = WIDGET_ID
    override fun getDisplayName() = "Kotlin/JS Environment"
    override fun isAvailable(project:Project):Boolean {
        val sync=project.getServiceIfCreated(ProjectSync::class.java) ?: return false
        return sync.imported!=null || sync.compatibility.status?.blocked==true
    }
    override fun createWidget(project:Project):StatusBarWidget = EnvironmentWidget(project)
}

private class EnvironmentWidget(private val project:Project) : StatusBarWidget, StatusBarWidget.TextPresentation {
    override fun ID() = WIDGET_ID
    override fun getPresentation() = this
    override fun getText():String {
        val sync=project.service<ProjectSync>()
        val status=sync.compatibility.status
        if (status?.blocked==true) return "kjs ${status.version} · 不兼容"
        val model=sync.imported ?: return "kjs"
        if (status?.degraded==true) return "kjs ${model.runtime.version} · ${sync.selectedEnvironment ?: model.name} · 部分功能不可用"
        return "kjs ${model.runtime.version} · ${sync.selectedEnvironment ?: model.name}"
    }
    override fun getTooltipText():String {
        val sync=project.service<ProjectSync>()
        if (sync.syncing) return "Synchronizing kjs project…"
        val status=sync.compatibility.status
        if (status?.blocked==true) return status.details()
        val model=sync.imported ?: return "Kotlin/JS"
        val engine=model.runtime.language?.let { "project JVM ${it.sha256.take(10)}" } ?: "legacy IDE fallback"
        return "Kotlin ${model.options["version"]} · ${model.libraries.size} KLIBs · ${model.processors.size} KSP · ${model.compilerPlugins.size} compiler plugin entries · $engine · IDEA plugin ${model.runtime.compatibility.host.version}" +
            if (status?.degraded==true) "\n"+status.details() else ""
    }
    override fun getAlignment() = 0.5f
    override fun getClickConsumer() = Consumer<MouseEvent> {
        val sync=project.service<ProjectSync>()
        val status=sync.compatibility.status
        if (sync.variants.size>1) chooseEnvironment(project)
        else if (status!=null && (status.blocked || status.degraded)) sync.compatibility.details(status)
        else sync.imported?.let { model ->
            val runtime=model.runtime
            Messages.showInfoMessage(project,listOf(getTooltipText(),runtime.home.path,
                "Node.js ${runtime.nodeVersion.orEmpty()} ${runtime.node}").joinToString("\n"),getText())
        }
    }
}
