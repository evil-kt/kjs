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
    override fun isAvailable(project:Project) =
        (project.getServiceIfCreated(ProjectSync::class.java)?.variants?.size ?: 0) > 1
    override fun createWidget(project:Project):StatusBarWidget = EnvironmentWidget(project)
}

private class EnvironmentWidget(private val project:Project) : StatusBarWidget, StatusBarWidget.TextPresentation {
    override fun ID() = WIDGET_ID
    override fun getPresentation() = this
    override fun getText() = "Kotlin/JS · " + (project.service<ProjectSync>().selectedEnvironment ?: "…")
    override fun getTooltipText() = "Select kjs analysis environment for overlapping source roots"
    override fun getAlignment() = 0.5f
    override fun getClickConsumer() = Consumer<MouseEvent> { chooseEnvironment(project) }
}
