plugins {
    kotlin("multiplatform") version "2.3.21"
    `maven-publish`
}

group = "dev.kjs"
version = "0.0.1-SNAPSHOT"
repositories { mavenCentral() }

kotlin {
    js { nodejs() }
    // The CLI embeds the same declarations in its built-ins by default.
    sourceSets.commonMain { kotlin.srcDir("../../tool/annotations") }
}

publishing {
    repositories {
        maven {
            name = "preview"
            url = uri(layout.buildDirectory.dir("repository"))
        }
    }
}
