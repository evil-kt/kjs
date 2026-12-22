import org.jetbrains.intellij.platform.gradle.TestFrameworkType

plugins {
    kotlin("jvm") version "2.5.0"
    id("org.jetbrains.intellij.platform") version "2.19.0"
}

group = "dev.kjs"
version = "0.3.0"

repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

val ideaHome = providers.environmentVariable("IDEA_HOME")
    .orElse(System.getProperty("user.home") + "/Applications/IntelliJ IDEA.app/Contents")

dependencies {
    intellijPlatform {
        local(ideaHome.get())
        bundledPlugin("com.intellij.java")
        bundledPlugin("org.jetbrains.kotlin")
        testFramework(TestFrameworkType.Platform)
        testFramework(TestFrameworkType.Plugin.Java)
    }
    testImplementation("junit:junit:4.13.2")
}

kotlin { jvmToolchain(25) }
sourceSets.main { kotlin.srcDir("../../../compiler/fir") }

val kvueDemo = providers.gradleProperty("kvueDemo").orNull == "true"
intellijPlatform {
    // Each development instance owns its TS socket and module classpath.
    val demo = if (kvueDemo) "kvue" else "projection"
    sandboxContainer = layout.projectDirectory.dir(".intellijPlatform/sandbox-$demo")
    instrumentCode = false
    buildSearchableOptions = false
    pluginConfiguration {
        ideaVersion { sinceBuild = "263"; untilBuild = "263.*" }
    }
}
tasks.runIde {
    composeHotReload = false
    composeHotReloadAgentConfiguration.setFrom(emptyList<Any>())
    args(file(if (kvueDemo) "../../kvue" else "../demo").absolutePath)
}

tasks.test {
    if (kvueDemo) {
        inputs.files("../../kvue/KVUE.iml", "../../kvue/src", "../../kvue/build/ide", "../../kvue/build/libs")
        systemProperty("kjs.kvue", file("../../kvue").absolutePath)
    }
    inputs.files("../db.ts", "../infer.mjs", "../service.mjs", "../npm.json", "../generate.mjs", "../../../package-lock.json")
    inputs.file("../demo/Query.iml")
    inputs.dir("../demo/src")
    systemProperty("kjs.sources", file("../demo/src").absolutePath)
    systemProperty("kjs.stdlib", ideaHome.get() + "/plugins/Kotlin/kotlinc/lib/kotlin-stdlib-js.klib")
    maxHeapSize = "2g"
    testLogging { showStandardStreams = true; exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
