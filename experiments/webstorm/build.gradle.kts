import org.jetbrains.intellij.platform.gradle.TestFrameworkType
import groovy.json.JsonSlurper
import org.jetbrains.kotlin.gradle.dsl.KotlinVersion
import org.jetbrains.kotlin.gradle.tasks.KotlinCompile
import java.security.MessageDigest
import java.util.HexFormat

plugins {
    kotlin("jvm") version "2.5.0"
    id("org.jetbrains.intellij.platform") version "2.19.0"
}

val manifest = JsonSlurper().parse(file("../../package.json")) as Map<*, *>
version = manifest["version"] as String
repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

kotlin {
    jvmToolchain(25)
    compilerOptions { languageVersion.set(KotlinVersion.KOTLIN_2_4) }
}

val webstormHome = file(providers.gradleProperty("webstormHome").get())
val kjsCache = file(providers.environmentVariable("KJS_CACHE").orNull
    ?: "${System.getProperty("user.home")}/.cache/kjs/v1")
val upstream = configurations.create("upstream") { isTransitive = false }
val kotlinInputs = mapOf(
    "kotlin-analysis-api-surface" to "963ea0f6bedd15bb8f0df964d9b4c53e62319293dade076768ee3518e662ef64",
    "kotlin-analysis-api-implementation" to "d59c1b37e453d0af0e03a368c2dc7270556d6ac84b30e5d98f7ce6b814254c36"
)

// Retain module indexes only on the compiler classpath. The upstream JARs
// contain another IntelliJ platform, which must never shadow WebStorm's SDK.
val prepareApi = tasks.register<Jar>("prepareApi") {
    archiveFileName.set("kotlin-api.jar")
    destinationDirectory.set(layout.buildDirectory.dir("frontend"))
    duplicatesStrategy = DuplicatesStrategy.EXCLUDE
    from(upstream.elements.map { artifacts ->
        artifacts.map { artifact ->
            val input = artifact.asFile
            val name = input.name.removeSuffix("-2.5.0.jar")
            val hash = MessageDigest.getInstance("SHA-256").digest(input.readBytes())
            check(HexFormat.of().formatHex(hash) == kotlinInputs.getValue(name)) { "Invalid ${input.name}" }
            zipTree(input)
        }
    })
    include("org/jetbrains/kotlin/**/*.class", "META-INF/*.kotlin_module", "META-INF/compiler.version",
        "META-INF/services/org.jetbrains.kotlin.builtins.BuiltInsLoader")
}
val frontend = sourceSets.create("frontend") {
    java.setSrcDirs(listOf("vendor/kotlin"))
    kotlin.setSrcDirs(listOf("vendor/kotlin"))
}
val packer = sourceSets.create("packer") { java.setSrcDirs(listOf("tools")) }
tasks.named<KotlinCompile>(frontend.getCompileTaskName("kotlin")) {
    compilerOptions.freeCompilerArgs.addAll(
        "-Xfriend-paths=" + prepareApi.get().archiveFile.get().asFile.absolutePath,
        "-Xname-based-destructuring=only-syntax", "-jvm-default=no-compatibility",
        "-opt-in=org.jetbrains.kotlin.fir.symbols.SymbolInternals",
        "-opt-in=org.jetbrains.kotlin.psi.KtImplementationDetail"
    )
}
val fir = layout.buildDirectory.file("frontend/fir.jar")
val bundleFir = tasks.register<JavaExec>("bundleFir") {
    val pluginClasses = sourceSets.main.get().output.classesDirs
    val hostClasses = frontend.output.classesDirs
    val licenses = file("vendor/kotlin/licenses")
    inputs.files(prepareApi, pluginClasses, hostClasses, licenses)
    outputs.file(fir)
    classpath = packer.runtimeClasspath
    mainClass.set("FirRuntime")
    args(prepareApi.get().archiveFile.get().asFile, fir.get().asFile, licenses,
        pluginClasses.asPath, hostClasses.asPath)
}
dependencies {
    intellijPlatform {
        local(webstormHome)
        bundledPlugin("com.intellij.xml")
        bundledPlugin("JavaScript")
        bundledPlugin("org.jetbrains.plugins.vue")
        testFramework(TestFrameworkType.Platform, "263.7307.200")
    }
    // Reuse kjs's content-addressed Maven cache on offline machines. The
    // same prepareApi digest check applies to both local and remote inputs.
    kotlinInputs.forEach { (name, sha) ->
        val cached = kjsCache.resolve("files/$sha/$name-2.5.0.jar")
        if (cached.isFile) add(upstream.name, files(cached))
        else add(upstream.name, "org.jetbrains.kotlin:$name:2.5.0@jar")
    }
    add(frontend.compileOnlyConfigurationName, files(prepareApi, fileTree(webstormHome.resolve("lib")) { include("*.jar") }))
    add(packer.implementationConfigurationName, "org.ow2.asm:asm-commons:9.9.1")
    compileOnly(files(frontend.output, prepareApi))
    testCompileOnly(files(frontend.output, prepareApi))
    runtimeOnly(files(bundleFir))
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
