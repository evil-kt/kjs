// Adapted from KSharp standalone/tools/Graph.java, closure.py and pack.py.
// Start at the WebStorm plugin's own bytecode, not the Rider frontend.
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import java.util.TreeMap;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipOutputStream;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.commons.ClassRemapper;
import org.objectweb.asm.commons.Remapper;

public final class FirRuntime {
    private static final String KOTLIN = "org/jetbrains/kotlin/";
    private final ArrayDeque<String> queue = new ArrayDeque<>();
    private final Map<String, byte[]> files = new TreeMap<>();

    private void scan(byte[] code) {
        var dependencies = new Remapper(Opcodes.ASM9) {
            @Override public String map(String name) {
                if (name.startsWith(KOTLIN)) queue.add(name + ".class");
                return name;
            }
        };
        new ClassReader(code).accept(new ClassRemapper(new ClassWriter(0), dependencies) {
            // Inner class tables can also mention unused siblings.
            @Override public void visitInnerClass(String name, String outer, String inner, int access) {}
            @Override public void visitNestMember(String name) {}
        }, ClassReader.SKIP_DEBUG);
    }

    private static Map<String, byte[]> classes(String dirs) throws IOException {
        var result = new HashMap<String, byte[]>();
        for (String dir : dirs.split(File.pathSeparator)) {
            var root = Path.of(dir);
            if (!Files.isDirectory(root)) continue;
            try (var paths = Files.walk(root)) {
                for (Path path : paths.filter(p -> p.toString().endsWith(".class")).toList()) {
                    result.put(root.relativize(path).toString().replace(File.separatorChar, '/'), Files.readAllBytes(path));
                }
            }
        }
        if (result.isEmpty()) throw new IOException("No classes under " + dirs);
        return result;
    }

    private static byte[] read(ZipFile jar, String name) throws IOException {
        var entry = jar.getEntry(name);
        if (entry == null) throw new IOException("Missing Kotlin runtime dependency " + name);
        try (var input = jar.getInputStream(entry)) { return input.readAllBytes(); }
    }

    private void build(ZipFile api, Path licenses, String plugin, String frontend) throws IOException {
        var overrides = classes(frontend);
        classes(plugin).values().forEach(this::scan);
        // Extension points, stub serializers, builtins and reflection roots.
        overrides.keySet().stream().filter(n -> n.startsWith(KOTLIN + "idea/")).forEach(queue::add);
        api.stream().map(ZipEntry::getName).filter(n -> n.startsWith(KOTLIN + "psi/stubs/") &&
                n.endsWith(".class")).forEach(queue::add);
        queue.add(KOTLIN + "parsing/KotlinParserDefinition.class");
        queue.add(KOTLIN + "psi/impl/KotlinElementTypeProviderImpl.class");
        queue.add(KOTLIN + "serialization/deserialization/builtins/BuiltInsLoaderImpl.class");
        while (!queue.isEmpty()) {
            var name = queue.remove();
            if (files.containsKey(name)) continue;
            var code = overrides.containsKey(name) ? overrides.get(name) : read(api, name);
            files.put(name, code);
            scan(code);
        }
        for (String name : new String[]{"META-INF/compiler.version",
                "META-INF/services/org.jetbrains.kotlin.builtins.BuiltInsLoader"}) {
            files.put(name, read(api, name));
        }
        for (String name : new String[]{"Apache-2.0.txt", "NOTICE.txt"}) {
            files.put("META-INF/licenses/" + name, Files.readAllBytes(licenses.resolve(name)));
        }
    }

    public static void main(String[] args) throws IOException {
        var runtime = new FirRuntime();
        try (var api = new ZipFile(args[0])) {
            runtime.build(api, Path.of(args[2]), args[3], args[4]);
        }
        try (var out = new ZipOutputStream(Files.newOutputStream(Path.of(args[1])))) {
            for (var file : runtime.files.entrySet()) {
                var entry = new ZipEntry(file.getKey());
                entry.setTime(0L);
                out.putNextEntry(entry);
                out.write(file.getValue());
                out.closeEntry();
            }
        }
    }
}
