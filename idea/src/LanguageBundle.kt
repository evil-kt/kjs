package dev.kjs.query

import com.google.gson.JsonParser
import java.io.ByteArrayInputStream
import java.io.File
import java.security.MessageDigest
import java.util.HexFormat
import java.util.zip.ZipInputStream

internal const val LANGUAGE_FILE = "lib/kjs-language.jar"
private const val ENTRY = "dev.kjs.query.ProjectLanguage"
private const val METADATA = "META-INF/kjs-language.json"
private const val MAX_BYTES = 8 * 1024 * 1024
private val bytecode = Regex("""dev/kjs/query/[a-zA-Z0-9_$]+\.class""")

// The platform loader sees the JDK, not the plugin. Link only the Kotlin
// standard library and ABI classes to the host. Missing implementation
// classes must not resolve to a different copy from the installed plugin.
private class LanguageLoader(private val classes: Map<String,ByteArray>) :
    ClassLoader(ClassLoader.getPlatformClassLoader()) {
    private val host = LanguageRuntime::class.java.classLoader

    override fun findClass(name: String): Class<*> {
        if (name.startsWith("kotlin.") || name.startsWith("org.jetbrains.annotations.") || shared(name))
            return host.loadClass(name)
        val data = classes[name] ?: throw ClassNotFoundException(name)
        return defineClass(name,data,0,data.size)
    }

    fun start(): LanguageRuntime {
        // Link all classes before publishing a new project model. No loader is
        // registered globally, and no JAR remains open while npm replaces it.
        for (name in classes.keys) loadClass(name,true)
        val engine = loadClass(ENTRY).asSubclass(LanguageRuntime::class.java).getConstructor().newInstance()
        check(engine.abi==LANGUAGE_ABI && engine.typeIr==TYPE_IR_VERSION) {
            "Expected language ABI $LANGUAGE_ABI and $TYPE_IR_VERSION"
        }
        return engine
    }
}

private val sharedTypes = setOf(
    LanguageRuntime::class, LanguageInput::class, TypeProjection::class, NamedRules::class, TypeRules::class,
    TsType::class, TypePlan::class, TypeCall::class, Binding::class, Outcome::class, NoRule::class, Mismatch::class, InferenceProblem::class,
    KotlinBinding::class, BindingRecords::class, BindingRecord::class, JsCallbackPolicy::class
).mapTo(mutableSetOf("dev.kjs.query.TypeModelKt")) { it.java.name }

private fun shared(name:String) = name.substringBefore('$') in sharedTypes
private fun sha256(bytes:ByteArray) = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes))

// This is version isolation, not a security boundary. Like the Node bridge,
// the engine is code from the project's installed CLI and requires trust.
internal class LanguageBundle private constructor(val sha256: String, val runtime: LanguageRuntime) {
    companion object {
        fun load(home: File, version: String, previous: LanguageBundle?): LanguageBundle {
            val file=home.resolve(LANGUAGE_FILE)
            check(file.isFile && file.canonicalFile==file) {
                "Missing or redirected $LANGUAGE_FILE in @evil-kt/kjs@$version. Reinstall the CLI or run npm run build:language in a source checkout."
            }
            val bytes=file.inputStream().use { it.readNBytes(MAX_BYTES+1) }
            check(bytes.size<=MAX_BYTES) { "Oversized kjs language bundle in $home" }
            val digest=sha256(bytes)
            if (previous?.sha256==digest) return previous
            val classes=mutableMapOf<String,ByteArray>()
            var expected:Map<String,String>?=null
            var remaining=MAX_BYTES
            try {
                ZipInputStream(ByteArrayInputStream(bytes)).use { input ->
                    while (true) {
                        val entry=input.nextEntry ?: break
                        require(classes.size<1024 && (entry.name==METADATA || bytecode.matches(entry.name))) {
                            "Unexpected language bundle entry: ${entry.name}"
                        }
                        val data=input.readNBytes(remaining+1)
                        remaining-=data.size
                        require(remaining>=0) { "Oversized language classes" }
                        if (entry.name==METADATA) {
                            val info=JsonParser.parseString(data.decodeToString()).asJsonObject
                            check(expected==null && info["version"]?.asString==version && info["abi"]?.toString()==LANGUAGE_ABI.toString()) {
                                "Language bundle version or ABI does not match @evil-kt/kjs@$version"
                            }
                            expected=info.getAsJsonObject("classes")?.entrySet()?.associate { it.key to it.value.asString }
                                ?: error("Missing language class index")
                        } else {
                            val name=entry.name.removeSuffix(".class").replace('/','.')
                            require(!shared(name) && classes.put(name,data)==null) { "Duplicate or host class: $name" }
                        }
                    }
                }
                val index=checkNotNull(expected) { "Missing kjs language metadata" }
                check(ENTRY in classes && index.size==classes.size && classes.all { (name,data) ->
                    index[name.replace('.','/')+".class"] == sha256(data)
                }) { "Incomplete kjs language bundle" }
                return LanguageBundle(digest, LanguageLoader(classes).start())
            } catch (e: LinkageError) {
                throw IllegalStateException("Incompatible language engine in @evil-kt/kjs@$version: ${e.message}", e)
            } catch (e: Exception) {
                throw IllegalStateException("Cannot load @evil-kt/kjs@$version language engine: ${e.message}", e)
            }
        }
    }
}
