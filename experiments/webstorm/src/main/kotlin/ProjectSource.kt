package dev.kjs.webstorm

import com.google.gson.Gson
import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.configurations.PathEnvironmentVariableUtil
import com.intellij.execution.process.CapturingProcessHandler
import java.io.File

internal fun projectSource(root: File, file: File, text: String): Projection? {
    val json = runNode(root, file, "/project.mjs", text).ifEmpty { return null }
    return Gson().fromJson(json, Model::class.java).project(text)
}

internal fun jsDeclarations(root: File, source: File, signatures: List<String>): Map<String, JsDeclaration?> {
    val gson = Gson()
    val json = runNode(root, source, "/declarations.mjs", gson.toJson(signatures))
    val declarations = gson.fromJson(json, Array<JsDeclaration?>::class.java)
    check(declarations.size == signatures.size)
    return signatures.zip(declarations).toMap()
}

private fun runNode(root: File, file: File, resource: String, text: String): String {
    val script = checkNotNull(Model::class.java.getResource(resource)).readText()
    val node = System.getenv("KJS_NODE")?.takeIf { it.isNotBlank() }
        ?: PathEnvironmentVariableUtil.getPathVariableValue()?.let { path ->
            val executable = if (File.separatorChar == '\\') "node.exe" else "node"
            PathEnvironmentVariableUtil.getPathDirs(path).asSequence()
                .map { File(it, executable) }.firstOrNull { it.isAbsolute && it.isFile && it.canExecute() }?.path
        }
        ?: error("Set KJS_NODE to a local Node.js 22.14+ executable")
    val cmd = GeneralCommandLine(node, "--input-type=module", "-e", script, file.absolutePath)
        .withCharset(Charsets.UTF_8).withWorkDirectory(root)
    val handler = CapturingProcessHandler(cmd)
    try {
        checkNotNull(handler.processInput).bufferedWriter().use { it.write(text) }
        val result = handler.runProcess(15000, true)
        check(!result.isTimeout && result.exitCode == 0) { result.stderr.takeLast(1200) }
        return result.stdout.trim()
    } finally {
        if (!handler.isProcessTerminated) handler.destroyProcess()
    }
}
