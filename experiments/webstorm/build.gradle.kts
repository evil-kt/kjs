import org.jetbrains.intellij.platform.gradle.TestFrameworkType
import java.util.zip.ZipFile

plugins {
    kotlin("jvm") version "2.4.21"
    id("org.jetbrains.intellij.platform") version "2.19.0"
}

version = "0.1.0-local"
repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

kotlin { jvmToolchain(21) }

val ksharp = file(providers.gradleProperty("ksharpHome").get())
val fir = ksharp.resolve("standalone/build/fir.jar")
// The slim runtime omits kotlin_module indexes for top-level FIR functions.
val api = ksharp.resolve("spikes/rider-kotlin-source/build/clr/fir.jar")
require(fir.isFile) { "Missing standalone KSharp library $fir" }
require(api.isFile) { "Missing KSharp build input $api" }
ZipFile(fir).use { jar ->
    val version = jar.getInputStream(jar.getEntry("META-INF/compiler.version")).bufferedReader().use { it.readText().trim() }
    require(version == "2.5.0") { "Expected Kotlin 2.5.0, got $version" }
    require(jar.getEntry("org/jetbrains/kotlin/parsing/KotlinParserDefinition.class") != null)
    require(jar.getEntry("META-INF/licenses/NOTICE.txt") != null)
    require(jar.entries().asSequence().none {
        it.name.startsWith("com/intellij/") || it.name.startsWith("com/jetbrains/rider/") || it.name.startsWith("dev/dotktr/")
    }) { "Expected the slim fir.jar without host or Rider classes" }
}
dependencies {
    intellijPlatform {
        local(providers.gradleProperty("webstormHome").get())
        bundledPlugin("com.intellij.xml")
        bundledPlugin("JavaScript")
        bundledPlugin("org.jetbrains.plugins.vue")
        testFramework(TestFrameworkType.Platform, "263.7307.200")
    }
    compileOnly(files(api))
    implementation(files(fir))
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.opentest4j:opentest4j:1.3.0")
}
intellijPlatform {
    buildSearchableOptions = false
    instrumentCode = false
    pluginConfiguration { ideaVersion { sinceBuild = "263"; untilBuild = "263.*" } }
}
tasks.test {
    maxHeapSize = "2g"
    providers.gradleProperty("kjsSample").orNull?.let {
        val sample = file(it)
        systemProperty("kjs.sample", sample.absolutePath)
        inputs.files(sample.resolve("package.json"), sample.resolve("kotlin.json"))
        // The local npm tarballs can be replaced without changing their versions.
        outputs.upToDateWhen { false }
    }
    testLogging { showStandardStreams = true; exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
