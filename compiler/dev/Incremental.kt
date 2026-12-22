@file:OptIn(org.jetbrains.kotlin.CoreEnvironmentDeprecation::class, org.jetbrains.kotlin.config.CompilerConfiguration.Internals::class,
    org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)

package dev.kjs.dev

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.PrintStream
import java.util.Base64
import org.jetbrains.kotlin.build.report.DoNothingICReporter
import org.jetbrains.kotlin.build.report.ICReporter
import org.jetbrains.kotlin.cli.common.ExitCode
import org.jetbrains.kotlin.cli.common.messages.MessageRenderer
import org.jetbrains.kotlin.cli.common.messages.PrintingMessageCollector
import org.jetbrains.kotlin.cli.js.K2JSCompiler
import org.jetbrains.kotlin.cli.extensionsStorage
import org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar
import org.jetbrains.kotlin.cli.jvm.compiler.EnvironmentConfigFiles
import org.jetbrains.kotlin.cli.jvm.compiler.KotlinCoreEnvironment
import org.jetbrains.kotlin.com.intellij.openapi.util.Disposer
import org.jetbrains.kotlin.config.CompilerConfiguration
import org.jetbrains.kotlin.config.Services
import org.jetbrains.kotlin.incremental.makeJsIncrementally
import org.jetbrains.kotlin.psi.KtPsiFactory

private fun encode(text: String) = Base64.getEncoder().encodeToString(text.toByteArray())

// One process and private caches per Vite server. Stdin EOF shuts it down.
fun main(args: Array<String>) {
    val (base, name, libraries, plugins) = args
    val root = File(base)
    var cursor = 4
    fun readFlags(): Array<String> {
        val count = args[cursor++].toInt()
        return Array(count) { args[cursor++] }
    }
    val commonFlags = readFlags()
    val frontendFlags = readFlags()
    val linkFlags = readFlags()
    val files = args.drop(cursor).map(::File)
    val disposable = Disposer.newDisposable()
    val config = CompilerConfiguration().apply { extensionsStorage = CompilerPluginRegistrar.ExtensionStorage() }
    val env = KotlinCoreEnvironment.createForProduction(disposable, config, EnvironmentConfigFiles.JS_CONFIG_FILES)
    val psi = KtPsiFactory(env.project)
    val bodyProperty = System.getProperty("kjs.bodyProperty")
    val bodyFactory = System.getProperty("kjs.bodyFactory")
    fun contract(text: String) = psi.contract(text, bodyProperty, bodyFactory)
    val contracts = mutableMapOf<File, List<String>>()
    var previous = emptyMap<File, String>()
    val changed = linkedSetOf<String>()
    var incremental = true
    var failed = false
    val useResident = System.getenv("KJS_RESIDENT_IR") != "0"
    val workspace = if (System.getenv("KJS_RESIDENT_FIR") == "0") null else FirWorkspace()
    val verifyFrontend = System.getenv("KJS_VERIFY_FIR") == "1"
    val verify = verifyFrontend || System.getenv("KJS_VERIFY_IR") == "1"
    val klib = File(root, "klib/$name.klib")
    val index = System.getProperty("kjs.componentIndex")?.let(::File)
    var resident: Resident? = null
    var rounds = 0
    val reporter = object : ICReporter by DoNothingICReporter {
        override fun reportCompileIteration(isIncremental: Boolean, sourceFiles: Collection<File>, exitCode: ExitCode) {
            incremental = incremental && isIncremental
            failed = failed || exitCode != ExitCode.OK
            changed.addAll(sourceFiles.map { it.absolutePath })
        }
    }
    try {
        for (line in System.`in`.bufferedReader().lineSequence()) {
            if (line != "build") break
            val log = ByteArrayOutputStream()
            try {
                val start = System.nanoTime()
                val next = files.associateWith { it.readText().replace("\r\n", "\n").replace('\r', '\n') }
                if (contracts.isEmpty()) {
                    next.forEach { (f, text) -> contracts[f] = contract(text) }
                } else if (next.any { (f, text) -> text != previous[f] && contracts[f] != contract(text) }) {
                    println("KJS\treset")
                    continue
                }
                val messages = PrintingMessageCollector(PrintStream(log), MessageRenderer.PLAIN_FULL_PATHS, false)
                val js = K2JSCompiler()
                fun arguments(vararg flags: String) = js.createArguments().also {
                    js.parseArguments(arrayOf("-libraries", libraries, *commonFlags,
                        "-ir-output-name", name, *flags), it)
                }
                fun frontend(prefix: String = "") = arguments("-ir-output-dir", "$base/${prefix}klib", *frontendFlags,
                    *plugins.split(File.pathSeparator).map { "-Xplugin=$it" }.toTypedArray())
                incremental = true
                failed = false
                changed.clear()
                val edits = files.filter { previous[it] != next[it] }
                val active = resident
                var firRound: FirWorkspace.Round? = null
                if (workspace == null) {
                    makeJsIncrementally(File(root, "ic"), files, frontend(), File(root, "history.bin"), messages, reporter)
                } else if (previous.isEmpty()) {
                    workspace.prime(js, frontend(), files, messages, disposable)
                    incremental = false
                    changed.addAll(files.map { it.absolutePath })
                } else {
                    val memory = active != null && edits.size == 1 && rounds < 128 && (!verify || verifyFrontend)
                    firRound = workspace.update(edits, messages, memory)
                    changed.addAll(firRound.files.map { it.absolutePath })
                }
                check(!failed && !messages.hasErrors()) { "Kotlin frontend failed" }
                val linked = System.nanoTime()
                fun backend(prefix: String = "", library: File = klib) = arguments("-Xir-produce-js", "-Xir-per-module", *linkFlags,
                    "-Xcache-directory=$base/${prefix}js-cache", "-Xinclude=$library", "-ir-output-dir", "$base/${prefix}out")
                val edited = changed.singleOrNull()
                val component = edited != null && index?.takeIf { it.isFile }?.useLines { rows ->
                    rows.any { it.substringAfterLast('\t') == edited }
                } == true
                var backendMode = "standard"
                var stages = emptyList<Long>()
                var reason = ""
                if (active != null && incremental && component && rounds < 128) {
                    try {
                        stages = active.refresh(klib, checkNotNull(edited), firRound?.fragment)
                        backendMode = "resident"
                        rounds++
                    } catch (e: Exception) {
                        // An absent signature or incompatible lowering must never
                        // publish a partial result or poison the next compilation.
                        reason = e.message?.lineSequence()?.firstOrNull()?.take(180) ?: e.javaClass.simpleName
                    }
                }
                if (backendMode != "resident") {
                    resident = null
                    if (firRound?.fragment != null) {
                        firRound = checkNotNull(workspace).update(edits, messages, false)
                        changed.addAll(firRound.files.map { it.absolutePath })
                    }
                    if (useResident) {
                        val seed = Resident()
                        seed.prime(js, backend(), messages)
                        resident = seed
                        backendMode = if (active == null) "prime" else "rebase"
                        rounds = 0
                    } else {
                        check(js.exec(messages, Services.EMPTY, backend()) == ExitCode.OK) { "Kotlin/JS link failed" }
                    }
                }
                check(!messages.hasErrors()) { "Kotlin/JS link failed" }
                val end = System.nanoTime()
                if (verify) {
                    var reference = klib
                    if (verifyFrontend) {
                        // The reference compiler owns its file history, output and plugin sidecars.
                        // Compare two compilations of the source rather than linking the same input twice.
                        val saved = listOf("kjs.componentIndex", "kjs.textSlots").associateWith { System.getProperty(it) }
                        try {
                            saved.forEach { (key, path) -> if (path != null) System.setProperty(key, "$path.reference") }
                            makeJsIncrementally(File(root, "reference-ic"), files, frontend("reference-"),
                                File(root, "reference-history.bin"), messages)
                            check(!messages.hasErrors()) { "Reference frontend failed" }
                        } finally {
                            saved.forEach { (key, path) -> if (path != null) System.setProperty(key, path) }
                        }
                        reference = File(root, "reference-klib/$name.klib")
                    }
                    check(K2JSCompiler().exec(messages, Services.EMPTY, backend("verify-", reference)) == ExitCode.OK)
                    for (ext in listOf("mjs", "d.mts")) {
                        val real = File(root, "out/$name.$ext")
                        val ref = File(root, "verify-out/$name.$ext")
                        check(real.readBytes().contentEquals(ref.readBytes())) { "Resident output differs from K2JS for ${real.name}" }
                    }
                }
                previous = next
                val firMode = when {
                    workspace == null -> "standard"
                    firRound == null -> "prime"
                    firRound.fragment != null -> "resident"
                    else -> "archive"
                }
                println(listOf("KJS", "ok", (linked - start) / 1000000, (end - linked) / 1000000,
                    incremental, encode(changed.joinToString("\u0000")), encode(log.toString()), backendMode,
                    resident?.moduleCount ?: 0, resident?.symbolCount ?: 0, stages.joinToString(","), encode(reason),
                    firMode, workspace?.sourceCount ?: 0, workspace?.libraryCount ?: 0,
                    firRound?.stages?.joinToString(",").orEmpty()).joinToString("\t"))
            } catch (e: Throwable) {
                val reason = log.toString().ifEmpty { e.stackTraceToString() }
                println("KJS\terror\t" + encode(reason))
            }
        }
    } finally {
        Disposer.dispose(disposable)
    }
}
