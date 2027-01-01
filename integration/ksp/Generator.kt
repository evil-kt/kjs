package sample

import com.google.devtools.ksp.processing.*
import com.google.devtools.ksp.symbol.KSAnnotated
import java.io.File

class Generator : SymbolProcessorProvider {
    override fun create(environment: SymbolProcessorEnvironment) = object : SymbolProcessor {
        override fun process(resolver: Resolver): List<KSAnnotated> {
            val files = resolver.getNewFiles().filter { it.packageName.asString() == "model" }.toList()
            if (files.isEmpty()) return emptyList()
            for (file in files) {
                val name = file.fileName.removeSuffix(".kt")
                val text = File(file.filePath).readText()
                val value = Regex("\"([a-z]+)\"").find(text)?.groupValues?.get(1) ?: continue
                if (value == "reject") error("No output for rejected input")
                val dependencies = if (environment.options["unowned"]=="true") Dependencies(false)
                    else Dependencies(environment.options["aggregate"]=="true", file)
                environment.codeGenerator.createNewFile(dependencies, "generated", name + "Generated").writer().use {
                    it.write("package generated\ninternal fun generated$name(): String = \"$value\"\n")
                }
            }
            return emptyList()
        }
    }
}
