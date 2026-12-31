plugins { kotlin("multiplatform") }

// Keep the portable IR in its own module. The JVM compiler plugin sources
// under compiler/backend and compiler/fir are deliberately outside this build.
val kmr = providers.environmentVariable("KMR_HOME").orNull?.let(::file)
    ?: rootDir.resolve("../../../kmr")
val sourceArchive = providers.environmentVariable("KMR_IR_SOURCES").orNull?.let(::file)
    ?: kmr.resolve("compiler/ir/build/distributions/kmr-ir-common.zip")
val unpackFrontend = tasks.register<Sync>("unpackFrontend") {
    inputs.property("portablePluginKey", 1)
    from(zipTree(sourceArchive)) {
        include("commonMain/**/*.kt")
        // Kotlin/JS cannot reflect qualified class names. This convenience
        // constructor only concerns JVM plugin keys, not serialized plugin ids.
        filesMatching("**/IrDeclarationOrigin.kt") {
            filter { line -> line.replace("pluginKey::class.qualifiedName!!", "requireNotNull(pluginKey::class.simpleName)") }
        }
    }
    into(layout.buildDirectory.dir("sources"))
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
    dependsOn("jsProductionExecutableCompileSync")
    from(layout.buildDirectory.dir("compileSync/js/main/productionExecutable/kotlin")) {
        include("*.mjs")
        into("kmr")
    }
    from(jsApi) { into("headers") }
    from(jsDependencies) { into("libraries") }
    into(layout.buildDirectory.dir("jsFrontend"))
}
