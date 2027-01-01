@file:OptIn(org.jetbrains.kotlin.CoreEnvironmentDeprecation::class, org.jetbrains.kotlin.config.CompilerConfiguration.Internals::class,
    org.jetbrains.kotlin.compiler.plugin.ExperimentalCompilerApi::class)

package dev.kjs.dev

import org.jetbrains.kotlin.js.config.JsGenerationGranularity
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.PrintStream
import java.util.Base64
import org.jetbrains.kotlin.build.report.DoNothingICReporter
import org.jetbrains.kotlin.build.report.ICReporter
import org.jetbrains.kotlin.cli.common.ExitCode
import org.jetbrains.kotlin.cli.common.arguments.K2JSCompilerArguments
import org.jetbrains.kotlin.cli.common.messages.MessageRenderer
import org.jetbrains.kotlin.cli.common.messages.MessageCollector
import org.jetbrains.kotlin.cli.common.messages.CompilerMessageSeverity
import org.jetbrains.kotlin.cli.common.messages.CompilerMessageSourceLocation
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

// CompilationException starts with a generic bug-report banner. Keep the
// failing call and the detail on the same log line, even for long calls.
private fun rebuildReason(error: Exception): String {
    val lines = error.message?.lines() ?: return error.javaClass.simpleName
    val detail = lines.firstOrNull { it.startsWith("Details: ") }
    val call = lines.firstOrNull { it.startsWith("Problem with ") }
    return if (detail != null) listOfNotNull(call?.take(120), detail.take(180)).joinToString(" — ")
        else lines.first().take(180)
}

// Only used on a cache miss. Runtime modules are supplied by the shared
// npm package and are never published from the development linker.
private class Relink(private val root: File, private val index: File, private val entry: String) {
    private fun snapshot() = File(root,"out").let { dir ->
        dir.walkTopDown().filter { it.isFile && (it.name.endsWith(".mjs") ||
            it.name.endsWith(".d.mts") || it.name.endsWith(".mjs.map")) }
            .filterNot { it.relativeTo(dir).invariantSeparatorsPath.startsWith("kotlin-kotlin-stdlib/") }
            .associate { it.relativeTo(dir).invariantSeparatorsPath to it.readBytes() }
    }
    private val modules = index.readLines().toSet()
    private val old = snapshot()

    // A new driver needs the unlowered dependency IR for its inline class
    // recipes. Reusing cached application JS can mix boxed and erased calls.
    fun prepare() {
        for (version in File(root,"js-cache").listFiles().orEmpty()) {
            for (dir in version.listFiles().orEmpty()) {
                if (!dir.name.startsWith("kotlin-stdlib-js.klib.") && !dir.deleteRecursively())
                    throw Rebuild("Cannot invalidate stale link artifacts")
            }
        }
    }

    fun outputs(source: String): List<String> {
        val current = snapshot()
        if (current.keys != old.keys || index.readLines().toSet()!=modules)
            throw Rebuild("Module layout changed on standard library relink")
        val target = modules.singleOrNull { it.substringBefore('\t')==source }?.substringAfter('\t')
            ?: throw Rebuild("Missing source module on standard library relink")
        val diff = current.filter { (path,data) -> !data.contentEquals(old.getValue(path)) }
        val changed = diff.keys.map { it.removeSuffix(".map") }.distinct()
        if (target !in changed || changed.any { it!=target && it!=entry })
            throw Rebuild("Declaration or another module changed on standard library relink")
        return changed
    }
}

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
    val perFile = "-Xir-per-file" in linkFlags
    val filesIndex = if (perFile) File(root, "modules.tsv") else null
    // Match the published stdlib's layout without exposing the link-only
    // declarations to the source session, KSP or the reference frontend.
    val linkLibraries = System.getProperty("kjs.stdlibLayout")?.let { libraries + File.pathSeparator + it } ?: libraries
    val initialFiles = args.drop(cursor).map(::File)
    val disposable = Disposer.newDisposable()
    val config = CompilerConfiguration().apply { extensionsStorage = CompilerPluginRegistrar.ExtensionStorage() }
    val env = KotlinCoreEnvironment.createForProduction(disposable, config, EnvironmentConfigFiles.JS_CONFIG_FILES)
    val psi = KtPsiFactory(env.project)
    val bodyProperty = System.getProperty("kjs.bodyProperty")
    val bodyFactory = System.getProperty("kjs.bodyFactory")
    val contracts = mutableMapOf<File, List<String>>()
    val lazyContracts = java.lang.Boolean.getBoolean("kjs.lazySourceAbi")
    var previous = emptyMap<File, String>()
    val changed = linkedSetOf<String>()
    var incremental = true
    var failed = false
    val useResident = System.getenv("KJS_RESIDENT_IR") != "0"
    val workspace = if (System.getenv("KJS_RESIDENT_FIR") == "0") null else FirWorkspace(perFile)
    val abi = if (perFile && useResident && workspace != null && !java.lang.Boolean.getBoolean("kjs.unknownProcessor"))
        SourceAbi(psi,bodyProperty,bodyFactory) else null
    fun contract(file: File, text: String) = psi.contract(text, bodyProperty, bodyFactory, perFile,
        if (perFile) workspace?.checkedResults(file).orEmpty() else emptySet())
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
            if (line != "build" && !line.startsWith("build\t")) break
            val request = line.split('\t')
            fun decodeField(index: Int) = request.getOrNull(index)?.takeIf { it.isNotEmpty() }
                ?.let { String(Base64.getDecoder().decode(it),Charsets.UTF_8) }
            val files = if (request.size > 2) decodeField(2)?.split('\u0000')?.map(::File).orEmpty() else initialFiles
            val focus = decodeField(1)?.let(::File)
            val log = ByteArrayOutputStream()
            var diagnostic = ""
            try {
                val start = System.nanoTime()
                // 只有显式提供完整变更通知的宿主才能复用其他文件的内存快照。批量编辑仍走全量核对。
                val tracked = java.lang.Boolean.getBoolean("kjs.trackedFocus") && focus != null &&
                    focus in previous && files.size == previous.size && files.all { it in previous }
                val next = if (tracked && focus != null) {
                    previous + (focus to focus.readText().replace("\r\n", "\n").replace('\r', '\n'))
                } else files.associateWith { it.readText().replace("\r\n", "\n").replace('\r', '\n') }
                val removed = previous.keys - next.keys
                val added = if (previous.isEmpty() && resident == null) emptySet() else next.keys - previous.keys
                val tree = removed.isNotEmpty() || added.isNotEmpty()
                if (tree && (abi == null || rounds >= 128 || (verify && !verifyFrontend)))
                    throw Rebuild("Changed source set requires a fresh session")
                val dirty = files.filter { previous[it] != next[it] }
                val structural = if (contracts.isEmpty() && resident == null) emptySet() else
                    dirty.filterTo(linkedSetOf()) { file ->
                        // 必须用上一轮成功的源码和 FIR 结果计算旧契约，不能用当前磁盘内容。
                        val old = contracts[file] ?: if (lazyContracts) previous[file]?.let { contract(file,it) } else null
                        old != contract(file,next.getValue(file))
                    }
                if (structural.isNotEmpty() && abi == null) throw Rebuild("Kotlin declaration contract changed")
                val printer = PrintingMessageCollector(PrintStream(log), MessageRenderer.PLAIN_FULL_PATHS, false)
                val messages = object : MessageCollector by printer {
                    override fun report(severity: CompilerMessageSeverity, message: String, location: CompilerMessageSourceLocation?) {
                        // Keep the full CLI log, but give Vite the compiler's own
                        // range and message, independent of terminal formatting.
                        if (diagnostic.isEmpty() && severity.isError && location != null &&
                            location.line > 0 && location.column > 0) {
                            diagnostic = listOf(encode(location.path),location.line,location.column,
                                location.lineEnd,location.columnEnd,encode(message)).joinToString("\t")
                        }
                        printer.report(severity,message,location)
                    }
                }
                val js = K2JSCompiler()
                fun arguments(vararg flags: String, classpath: String = libraries) = js.createArguments().also {
                    js.parseArguments(arrayOf("-libraries", classpath, *commonFlags,
                        "-ir-output-name", name, *flags), it)
                }
                fun frontend(prefix: String = "") = arguments("-ir-output-dir", "$base/${prefix}klib", *frontendFlags,
                    *plugins.split(File.pathSeparator).map { "-Xplugin=$it" }.toTypedArray())
                incremental = true
                failed = false
                changed.clear()
                // Other files may still have JS-only text edits. A resident
                // body update can leave these in their own modules.
                val edits = if (!tree && focus != null && focus in dirty && structural.all { it == focus }) listOf(focus) else dirty
                val active = resident
                val plan = if (active != null) abi?.plan(edits,structural,next,removed,previous) else null
                var firRound: FirWorkspace.Round? = null
                if (workspace == null) {
                    makeJsIncrementally(File(root, "ic"), files, frontend(), File(root, "history.bin"), messages, reporter)
                } else if (previous.isEmpty() && active == null) {
                    workspace.prime(js, frontend(), files, messages, disposable)
                    abi?.prime(next,workspace.initialLookups)
                    incremental = false
                    changed.addAll(files.map { it.absolutePath })
                } else {
                    val memory = active != null && (edits.size == 1 || plan != null) && rounds < 128 && (!verify || verifyFrontend)
                    firRound = workspace.update(if (memory) plan?.files?.toList() ?: edits else dirty,
                        messages,memory,if (memory) abi else null,if (memory) plan else null)
                    changed.addAll(firRound.files.map { it.absolutePath })
                }
                check(!failed && !messages.hasErrors()) { "Kotlin frontend failed" }
                if ((!lazyContracts || abi == null) && contracts.isEmpty() && active == null) next.forEach { (f,text) -> contracts[f] = contract(f,text) }
                val linked = System.nanoTime()
                fun backend(prefix: String = "", library: File = klib) = arguments("-Xir-produce-js",
                    *(if (perFile) emptyArray() else arrayOf("-Xir-per-module")), *linkFlags,
                    "-Xcache-directory=$base/${prefix}js-cache", "-Xinclude=$library", "-ir-output-dir", "$base/${prefix}out",
                    classpath = linkLibraries)
                fun linkOnce(compiler: K2JSCompiler, args: K2JSCompilerArguments, mode: String) {
                    val granularity = if (perFile) JsGenerationGranularity.PER_FILE else JsGenerationGranularity.PER_MODULE
                    Resident(granularity=granularity,mode=mode).prime(compiler,args,messages)
                }
                val edited = changed.singleOrNull()
                val component = edited != null && index?.takeIf { it.isFile }?.useLines { rows ->
                    rows.any { File(it.substringAfterLast('\t')) == File(edited) }
                } == true
                var backendMode = "standard"
                var stages = emptyList<Long>()
                var reason = ""
                var relink: Relink? = null
                var emitted = emptyList<String>()
                if (active != null && incremental && (changed.isNotEmpty() || tree) && (perFile || component) && rounds < 128) {
                    try {
                        // IR 文件名统一使用正斜杠，文件系统和前端仍保留本机路径。
                        val dirtyPaths = changed.mapTo(mutableSetOf()) { File(it).invariantSeparatorsPath }
                        val exportPaths = plan?.exports.orEmpty().mapTo(mutableSetOf()) { File(it).invariantSeparatorsPath }
                        stages = active.refresh(klib, dirtyPaths, firRound?.fragments, exportPaths,
                            removed.mapTo(mutableSetOf()) { it.invariantSeparatorsPath })
                        emitted = active.emitted
                        backendMode = "resident"
                        rounds++
                    } catch (e: Exception) {
                        // An absent signature or incompatible lowering must never
                        // publish a partial result or poison the next compilation.
                        reason = rebuildReason(e)
                        if (System.getenv("KJS_DEBUG_REBUILD") == "1") e.printStackTrace()
                        if (e is MissingDependency && e.signature.isPubliclyVisible &&
                            e.signature.packageFqName().asString().substringBefore('.')=="kotlin" &&
                            linkLibraries != libraries && filesIndex != null && firRound?.fragments != null &&
                            plan != null && !tree && structural.isEmpty() && !plan.imports && plan.names.isEmpty() &&
                            dirty.size==1 && changed.size==1) {
                            relink = Relink(root,filesIndex,"$name.mjs")
                        }
                    }
                }
                if (backendMode != "resident") {
                    if (perFile && previous.isNotEmpty() && relink == null) {
                        // A new dependency edge or a different component
                        // contract may require other files to export symbols.
                        // Re-prime from all current inputs, including text edits.
                        println("KJS\treset\t" + encode(reason.ifEmpty { "Full link required" }))
                        continue
                    }
                    resident = null
                    if (firRound?.fragments != null) {
                        firRound = checkNotNull(workspace).update(dirty, messages, false)
                        changed.addAll(firRound.files.map { it.absolutePath })
                    }
                    if (useResident) {
                        val seed = Resident(filesIndex)
                        relink?.prepare()
                        try {
                            seed.prime(js, backend(), messages)
                        } catch (e: Exception) {
                            if (relink == null) throw e
                            throw Rebuild("Standard library relink failed: " + rebuildReason(e))
                        }
                        if (relink != null) emitted = relink.outputs(checkNotNull(edited))
                        resident = seed
                        backendMode = if (active == null) "prime" else "rebase"
                        rounds = 0
                    } else {
                        linkOnce(js,backend(),"standard")
                    }
                }
                check(!messages.hasErrors()) { "Kotlin/JS link failed" }
                val end = System.nanoTime()
                if (verify && files.isNotEmpty()) {
                    var reference = klib
                    if (verifyFrontend) {
                        // The reference compiler owns its file history, output and plugin sidecars.
                        // Compare two compilations of the source rather than linking the same input twice.
                        val saved = listOf("kjs.componentIndex", "kjs.textSlots").associateWith { System.getProperty(it) }
                        try {
                            saved.forEach { (key, path) -> if (path != null) System.setProperty(key, "$path.reference") }
                            if (perFile) {
                                val referenceArgs = frontend("reference-").apply { freeArgs = files.map { it.path } }
                                check(js.exec(messages,Services.EMPTY,referenceArgs) == ExitCode.OK) { "Reference frontend failed" }
                            } else makeJsIncrementally(File(root, "reference-ic"), files, frontend("reference-"),
                                File(root, "reference-history.bin"), messages)
                            check(!messages.hasErrors()) { "Reference frontend failed" }
                        } finally {
                            saved.forEach { (key, path) -> if (path != null) System.setProperty(key, path) }
                        }
                        reference = File(root, "reference-klib/$name.klib")
                    }
                    // A warm PER_FILE linker can omit unchanged output proxies.
                    // Force the reference link to materialize the entire graph.
                    if (perFile) {
                        File(root,"verify-js-cache").deleteRecursively()
                        if (tree) File(root,"verify-out").deleteRecursively()
                    }
                    linkOnce(K2JSCompiler(),backend("verify-", reference),"verify")
                    val outputs = if (!tree && emitted.isNotEmpty() && dirty.any { it.absolutePath !in changed }) emitted
                    else if (perFile) File(root,"out").walkTopDown()
                        .filter { it.isFile && (it.name.endsWith(".mjs") || it.name.endsWith(".d.mts")) }
                        .map { it.relativeTo(File(root,"out")).invariantSeparatorsPath }.filterNot { it.startsWith("kotlin-kotlin-stdlib") }.toList()
                    else listOf("$name.mjs", "$name.d.mts")
                    if (tree) {
                        val expected = File(root,"verify-out").walkTopDown()
                            .filter { it.isFile && (it.name.endsWith(".mjs") || it.name.endsWith(".d.mts")) }
                            .map { it.relativeTo(File(root,"verify-out")).invariantSeparatorsPath }.filterNot { it.startsWith("kotlin-kotlin-stdlib") }.toSet()
                        check(outputs.toSet() == expected) { "K2JS module mismatch: extra ${outputs-expected}, missing ${expected-outputs.toSet()}" }
                    }
                    for (path in outputs) {
                        val real = File(root, "out/$path")
                        val ref = File(root, "verify-out/$path")
                        check(real.readBytes().contentEquals(ref.readBytes())) {
                            val a = real.readLines()
                            val b = ref.readLines()
                            val diff = (0 until maxOf(a.size,b.size)).first { a.getOrNull(it) != b.getOrNull(it) }
                            "Resident output differs from K2JS for $path:${diff+1}\n" +
                                "resident: " + a.drop(diff).take(5).joinToString("\n") +
                                "\nreference: " + b.drop(diff).take(5).joinToString("\n")
                        }
                    }
                }
                var impact = ""
                if (plan != null && abi != null && workspace != null && firRound != null) {
                    workspace.accept(firRound,plan)
                    abi.commit(plan,firRound.lookups)
                    if (!tree && edits.size==1 && !plan.imports && plan.exports.isEmpty()) {
                        val file = edits.single()
                        impact = abi.memberImpact(file,previous.getValue(file),next)
                    }
                    for (f in removed) contracts.remove(f)
                    for (f in plan.files) contracts[f] = contract(f,next.getValue(f))
                }
                previous = if (!tree && emitted.isNotEmpty() && focus != null)
                    previous + changed.map { File(it) }.associateWith { next.getValue(it) } else next
                val firMode = when {
                    workspace == null -> "standard"
                    firRound == null -> "prime"
                    firRound.fragments != null -> "resident"
                    else -> "archive"
                }
                println(listOf("KJS", "ok", (linked - start) / 1000000, (end - linked) / 1000000,
                    incremental, encode(changed.joinToString("\u0000")), encode(log.toString()), backendMode,
                    resident?.moduleCount ?: 0, resident?.symbolCount ?: 0, stages.joinToString(","), encode(reason),
                    firMode, workspace?.sourceCount ?: 0, workspace?.libraryCount ?: 0,
                    firRound?.stages?.joinToString(",").orEmpty(), encode(emitted.joinToString("\u0000")),
                    encode(plan?.names?.joinToString("\u0000") { "${it.scope}.${it.name}" }.orEmpty()),
                    plan?.imports == true,encode(added.joinToString("\u0000") { it.path }),
                    encode(removed.joinToString("\u0000") { it.path }),
                    encode(resident?.deleted.orEmpty().joinToString("\u0000")),encode(impact)).joinToString("\t"))
            } catch (e: Rebuild) {
                println("KJS\treset\t" + encode(e.why) + "\tclean")
            } catch (_: FirWorkspace.ResultChanged) {
                println("KJS\treset\t" + encode("Inferred result type changed"))
            } catch (e: Throwable) {
                val reason = if (log.toString().contains(": error:")) log.toString() else log.toString() + e.stackTraceToString()
                println("KJS\terror\t" + encode(reason) + "\t" + diagnostic)
            }
        }
    } finally {
        Disposer.dispose(disposable)
    }
}
