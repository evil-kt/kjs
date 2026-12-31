plugins { kotlin("multiplatform") }

kotlin {
    js {
        useEsModules()
        nodejs()
        binaries.executable()
    }
    sourceSets {
        jsMain.dependencies { implementation("org.jetbrains:syntax-api:0.3.376") }
    }
}

tasks.register<Sync>("stageSyntax") {
    dependsOn("jsProductionExecutableCompileSync")
    from(layout.buildDirectory.dir("compileSync/js/main/productionExecutable/kotlin")) { include("*.mjs") }
    from("api.mjs")
    into(layout.buildDirectory.dir("runtime"))
}
