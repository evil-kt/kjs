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

tasks.register<Sync>("stageCompiler") {
    dependsOn("wasmJsProductionExecutableCompileSync")
    from(layout.buildDirectory.dir("compileSync/wasmJs/main/productionExecutable/kotlin")) {
        include("*.wasm", "*.mjs", "custom-formatters.js")
    }
    into(layout.buildDirectory.dir("compiler"))
}
