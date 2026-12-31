plugins { kotlin("multiplatform") }

// Keep the portable IR in its own module. The JVM compiler plugin sources
// under compiler/backend and compiler/fir are deliberately outside this build.
val kmr = providers.environmentVariable("KMR_HOME").orNull?.let(::file)
    ?: rootDir.resolve("../../../kmr")
val sourceArchive = providers.environmentVariable("KMR_IR_SOURCES").orNull?.let(::file)
    ?: kmr.resolve("compiler/ir/build/distributions/kmr-ir-common.zip")
val rawArchive = providers.environmentVariable("KMR_RAW_FIR_SOURCES").orNull?.let(::file)
val patches = listOf("stdlib", "symbols", "resolve", "fir2ir").map { file("$it.patch") }
val operations = objects.newInstance<SourcePatch>()
abstract class SourcePatch @Inject constructor(private val commands: ExecOperations) {
    fun applyTo(root: File, patch: File) {
        commands.exec {
            workingDir(root)
            // The extracted source tree is independent of the enclosing KJS checkout.
            environment("GIT_CEILING_DIRECTORIES", root.parentFile.absolutePath)
            commandLine("git", "apply", "--no-index", patch.absolutePath)
        }
    }
}

val unpackFrontend = tasks.register<Sync>("unpackFrontend") {
    inputs.property("portablePluginKey", 1)
    inputs.files(patches)
    from(zipTree(sourceArchive)) {
        include("commonMain/**/*.kt")
        // Only the bridge needs to reconstruct an already decoded library.
        filesMatching("**/KlibArchive.kt") {
            filter { line -> line.replace("class Klib private constructor(", "class Klib internal constructor(") }
        }
        // Kotlin/JS cannot reflect qualified class names. This convenience
        // constructor only concerns JVM plugin keys, not serialized plugin ids.
        filesMatching("**/IrDeclarationOrigin.kt") {
            filter { line -> line.replace("pluginKey::class.qualifiedName!!", "requireNotNull(pluginKey::class.simpleName)") }
        }
    }
    into(layout.buildDirectory.dir("sources"))
    doLast { patches.forEach { patch -> operations.applyTo(destinationDir, patch) } }
}

kotlin {
    compilerOptions.freeCompilerArgs.add("-Xcollection-literals")
    jvmToolchain(21)
    jvm()
    js {
        nodejs()
        useEsModules()
        binaries.executable()
    }
    wasmJs { nodejs() }
    applyDefaultHierarchyTemplate {
        common {
            group("seed") {
                withJvm()
                withWasmJs()
            }
        }
    }
    sourceSets {
        commonMain {
            kotlin.srcDir(unpackFrontend)
            dependencies {
                api("org.jetbrains:syntax-api:0.3.376")
                api("org.jetbrains.kotlinx:kotlinx-collections-immutable:0.5.2")
                implementation("org.jetbrains:annotations:26.0.2")
            }
        }
        all {
            languageSettings.optIn("org.jetbrains.kotlin.fir.declarations.DirectDeclarationsAccess")
            languageSettings.optIn("org.jetbrains.kotlin.fir.declarations.ResolveStateAccess")
            languageSettings.optIn("org.jetbrains.kotlin.fir.FirImplementationDetail")
            languageSettings.optIn("org.jetbrains.kotlin.fir.expressions.UnresolvedExpressionTypeAccess")
            languageSettings.optIn("org.jetbrains.kotlin.ir.IrImplementationDetail")
            languageSettings.optIn("org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI")
            languageSettings.optIn("kotlin.contracts.ExperimentalContracts")
        }
    }
}

val jsDependencies = tasks.register<Sync>("jsDependencies") {
    from(configurations.named("jsCompileClasspath"))
    into(layout.buildDirectory.dir("jsDependencies"))
}

val jsApi = tasks.register<Zip>("jsApi") {
    dependsOn("compileKotlinJs")
    from(layout.buildDirectory.dir("classes/kotlin/js/main")) {
        include("default/manifest", "default/linkdata/**/*.knm")
    }
    archiveFileName.set("kmr-frontend.klib")
    destinationDirectory.set(layout.buildDirectory.dir("api"))
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}

tasks.register<Sync>("stageJsFrontend") {
    inputs.property("layoutVersion", 4)
    dependsOn("jsProductionExecutableCompileSync")
    from(layout.buildDirectory.dir("compileSync/js/main/productionExecutable/kotlin")) {
        include("*.mjs")
        into("kmr")
    }
    // The raw FIR source archive also contains its complete syntax dependency.
    // A standalone IR archive can still be used for a parser-only bootstrap.
    from(zipTree(rawArchive ?: sourceArchive)) {
        if (rawArchive != null) include("commonMain/**/*.kt")
        else include("commonMain/dev/evilkt/kmr/syntax/**/*.kt", "commonMain/org/jetbrains/kotlin/kmp/**/*.kt",
            "commonMain/*FlexLexer.kt")
        eachFile { path = "parser/" + path.removePrefix("commonMain/") }
        includeEmptyDirs = false
    }
    // Rebuild the upstream reader verbatim, including its private constructor.
    from(zipTree(sourceArchive)) {
        include("commonMain/dev/evilkt/kmr/resolve/KlibArchive.kt")
        eachFile { path = "support/" + name }
        includeEmptyDirs = false
    }
    from(unpackFrontend) {
        include("commonMain/dev/evilkt/kmr/resolve/Library.kt", "commonMain/dev/evilkt/kmr/resolve/CommonHeaders.kt")
        eachFile { path = "support/" + name }
        includeEmptyDirs = false
    }
    from(jsApi) { into("headers") }
    from(jsDependencies) { into("libraries") }
    into(layout.buildDirectory.dir("jsFrontend"))
}
