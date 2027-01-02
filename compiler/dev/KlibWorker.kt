@file:OptIn(org.jetbrains.kotlin.CoreEnvironmentDeprecation::class, org.jetbrains.kotlin.config.CompilerConfiguration.Internals::class,
    org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)

package dev.kjs.dev

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.PrintStream
import java.security.MessageDigest
import java.util.Base64
import java.util.zip.ZipFile
import org.jetbrains.kotlin.cli.common.ExitCode
import org.jetbrains.kotlin.cli.extensionsStorage
import org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar
import org.jetbrains.kotlin.cli.js.K2JSCompiler
import org.jetbrains.kotlin.cli.jvm.compiler.EnvironmentConfigFiles
import org.jetbrains.kotlin.cli.jvm.compiler.KotlinCoreEnvironment
import org.jetbrains.kotlin.com.intellij.openapi.util.Disposer
import org.jetbrains.kotlin.config.CompilerConfiguration
import org.jetbrains.kotlin.psi.KtPsiFactory

// 仅用于无编译器插件的 Kotlin 2.5 JS 模块。每个请求独立创建编译器，复用 JVM 和 JIT。
private fun surface(output: File, sources: List<String>, psi: KtPsiFactory): String {
    val hash = MessageDigest.getInstance("SHA-256")
    fun add(bytes: ByteArray) {
        hash.update(bytes.size.toString().toByteArray())
        hash.update(0)
        hash.update(bytes)
    }
    ZipFile(output).use { zip ->
        val entries = zip.entries().asSequence().filter { !it.isDirectory &&
            (it.name.startsWith("default/linkdata/") || it.name.startsWith("default/ir_inlinable_functions/")) }
            .sortedBy { it.name }.toList()
        check(entries.any { it.name.startsWith("default/linkdata/") }) { "无法识别 KLIB 元数据" }
        for (entry in entries) {
            add(entry.name.toByteArray())
            add(zip.getInputStream(entry).use { it.readBytes() })
        }
    }
    // 仅省略普通已知类型函数体。默认值、内联、常量、契约与推断返回值仍参与指纹。
    for (path in sources) {
        add(path.toByteArray())
        val text = File(path).readText().replace("\r\n", "\n").replace('\r', '\n')
        for (part in psi.contract(text, null, null, perFile = true)) add(part.toByteArray())
    }
    return hash.digest().joinToString("") { "%02x".format(it) }
}

fun main() {
    val disposable = Disposer.newDisposable()
    val config = CompilerConfiguration().apply { extensionsStorage = CompilerPluginRegistrar.ExtensionStorage() }
    val env = KotlinCoreEnvironment.createForProduction(disposable, config, EnvironmentConfigFiles.JS_CONFIG_FILES)
    val psi = KtPsiFactory(env.project)
    val encoder = Base64.getEncoder()
    try {
        for (line in System.`in`.bufferedReader().lineSequence()) {
            val log = ByteArrayOutputStream()
            val result = runCatching {
                val parts = String(Base64.getDecoder().decode(line), Charsets.UTF_8).split('\u0000')
                val output = File(parts[0])
                val args = parts.drop(2)
                val sources = args.takeLast(parts[1].toInt())
                val code = K2JSCompiler().exec(PrintStream(log, true, Charsets.UTF_8), *args.toTypedArray())
                check(code == ExitCode.OK && output.isFile) { "Kotlin/JS 模块编译失败 $code" }
                surface(output, sources, psi)
            }.getOrElse {
                log.write(it.stackTraceToString().toByteArray())
                "error"
            }
            println("KLIB\t$result\t" + encoder.encodeToString(log.toByteArray()))
        }
    } finally {
        Disposer.dispose(disposable)
    }
}
