package dev.kjs.query

import com.intellij.ide.BrowserUtil
import com.intellij.ide.trustedProjects.TrustedProjects
import com.intellij.ide.util.PropertiesComponent
import com.intellij.notification.Notification
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.util.text.StringUtil

// Independent of installation advice. A warning never masks a missing
// dependency, and ignoring it never suppresses a later compatibility error.
internal class CompatibilityNotices(private val project:Project) {
    @Volatile var status:Compatibility? = null
        private set
    @Volatile var notification:Notification? = null
        private set

    private fun key(report:Compatibility)="kjs.ignoreOptional."+report.ignoreKey

    @Synchronized fun ignore(report:Compatibility) {
        if (!report.degraded || status!=report || project.isDisposed) return
        PropertiesComponent.getInstance(project).setValue(key(report),true)
        notification?.expire()
        notification=null
    }

    @Synchronized fun update(next:Compatibility?, sync:()->Unit = {}) {
        if (status==next) return
        notification?.expire()
        notification=null
        status=next
        if (next==null || project.isDisposed || !TrustedProjects.isProjectTrusted(project)) return
        if (!next.blocked && !next.degraded) return
        if (next.degraded && PropertiesComponent.getInstance(project).getBoolean(key(next))) return
        val item=NotificationGroupManager.getInstance().getNotificationGroup("kjs").createNotification(
            next.title,StringUtil.escapeXmlEntities(next.details()).replace("\n","<br>"),
            if (next.blocked) NotificationType.ERROR else NotificationType.WARNING)
        fun action(name:String, run:()->Unit) {
            item.addAction(NotificationAction.createSimple(name) {
                if (!project.isDisposed && notification===item && TrustedProjects.isProjectTrusted(project)) run()
            })
        }
        val download=next.download
        action(if (download==null) "查看插件版本" else "下载配套插件 ${next.version}") {
            BrowserUtil.browse(download ?: RELEASES)
        }
        action("查看详情") { details(next) }
        if (next.blocked) action("重新同步",sync)
        else action("忽略此版本") { ignore(next) }
        notification=item
        item.notify(project)
    }

    fun details(report:Compatibility) {
        val text=report.details()+"\n\n请在 Settings → Plugins → Install Plugin from Disk 选择下载的 ZIP，按提示重启 IDEA。"
        val label=if (report.download==null) "查看插件版本" else "下载配套插件 ${report.version}"
        if (Messages.showOkCancelDialog(project,text,report.title,label,"关闭",Messages.getInformationIcon())==Messages.OK)
            BrowserUtil.browse(report.download ?: RELEASES)
    }
}
