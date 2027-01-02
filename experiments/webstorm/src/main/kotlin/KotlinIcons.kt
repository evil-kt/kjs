package dev.kjs.webstorm

import com.intellij.icons.AllIcons
import org.jetbrains.kotlin.idea.KotlinIconProviderService

class KotlinIcons : KotlinIconProviderService() {
    override fun getFileIcon() = AllIcons.FileTypes.Text
    override fun getBuiltInFileIcon() = fileIcon
}
