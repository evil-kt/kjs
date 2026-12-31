plugins { kotlin("multiplatform") version "2.5.0" }

kotlin {
    jvmToolchain(21)
    jvm()
    wasmJs {
        nodejs()
        binaries.executable()
    }
    sourceSets {
        commonMain.dependencies { api(project(":frontend")) }
        commonTest.dependencies { implementation(kotlin("test")) }
        all {
            languageSettings.optIn("org.jetbrains.kotlin.ir.IrImplementationDetail")
            languageSettings.optIn("org.jetbrains.kotlin.ir.symbols.UnsafeDuringIrConstructionAPI")
        }
    }
}

val jsLibrary = configurations.create("jsLibrary") { isTransitive = false }
dependencies { jsLibrary("org.jetbrains.kotlin:kotlin-stdlib-js:2.5.0@klib") }

// Only the JS declarations are needed to resolve annotations and external APIs.
val headers = tasks.register<Zip>("jsHeaders") {
    from(provider { zipTree(jsLibrary.singleFile) }) {
        include("default/manifest", "default/linkdata/**/*.knm")
    }
    archiveFileName.set("stdlib-headers.klib")
    destinationDirectory.set(layout.buildDirectory.dir("headers"))
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}

val stage = tasks.register<Sync>("stageCompiler") {
    from(headers)
    from("kjs-kmr-cli.mjs", "../../tool/kmr-backend.mjs", "../../LICENSE", "../../THIRD_PARTY_NOTICES.md", "NOTICE", "README.md")
    dependsOn("wasmJsProductionExecutableCompileSync")
    from(layout.buildDirectory.dir("compileSync/wasmJs/main/productionExecutable/kotlin")) {
        include("*.wasm", "*.mjs", "custom-formatters.js")
    }
    into(layout.buildDirectory.dir("compiler"))
}

tasks.register<Zip>("compilerZip") {
    from(stage)
    archiveFileName.set("kjs-kmr-wasm.zip")
    destinationDirectory.set(layout.buildDirectory.dir("distributions"))
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}
