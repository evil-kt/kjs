package dev.kjs.webstorm

import com.google.gson.Gson
import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.configurations.PathEnvironmentVariableUtil
import com.intellij.execution.process.CapturingProcessHandler
import java.io.File

internal fun projectSource(root: File, file: File, text: String): Projection? {
    val script = checkNotNull(Model::class.java.getResource("/project.mjs")).readText()
    val node = System.getenv("KJS_NODE")?.takeIf { it.isNotBlank() }
        ?: PathEnvironmentVariableUtil.findFirst("node")?.toString()
        ?: error("Set KJS_NODE to a local Node.js 22.14+ executable")
    val cmd = GeneralCommandLine(node, "--input-type=module", "-e", script, file.absolutePath)
        .withCharset(Charsets.UTF_8).withWorkDirectory(root)
    val handler = CapturingProcessHandler(cmd)
    try {
        checkNotNull(handler.processInput).bufferedWriter().use { it.write(text) }
        val result = handler.runProcess(15000, true)
        check(!result.isTimeout && result.exitCode == 0) { result.stderr.takeLast(1200) }
        val json = result.stdout.trim().ifEmpty { return null }
        return Gson().fromJson(json, Model::class.java).project(text)
    } finally {
        if (!handler.isProcessTerminated) handler.destroyProcess()
    }
}
