package dev.kjs.query

import com.google.gson.JsonParser
import com.intellij.ide.impl.OpenProjectTask
import com.intellij.ide.impl.ProjectUtil
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.projectImport.ProjectOpenProcessor

// Only claim an explicitly selected kjs manifest. A directory still goes
// through IDEA's normal open + project-trust flow and the startup activity.
class PackageOpen : ProjectOpenProcessor() {
    override val name = "kjs Kotlin/JS"
    override fun canOpenProject(file: VirtualFile): Boolean {
        if (file.isDirectory || !file.isInLocalFileSystem) return false
        if (file.name == "kotlin.json") return true
        if (file.name != "package.json") return false
        if (file.parent?.findChild("kotlin.json") != null) return true
        return runCatching {
            JsonParser.parseString(String(file.contentsToByteArray(), Charsets.UTF_8))
                .asJsonObject.getAsJsonObject("kjs")?.let { !it.has("format") && (!it.has("platforms") || it.has("module")) } == true
        }.getOrDefault(false)
    }
    override fun lookForProjectsInDirectory() = false
    override suspend fun openProjectAsync(virtualFile: VirtualFile, projectOpenOptions: ProjectOpenOptions): Project? {
        val options = OpenProjectTask {
            forceOpenInNewFrame = projectOpenOptions.forceOpenInNewFrame
            projectToClose = projectOpenOptions.projectToClose
        }
        return ProjectUtil.openOrImportAsync(virtualFile.parent.toNioPath(), options)
    }
}
