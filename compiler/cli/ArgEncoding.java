import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;

// The Windows JDK launcher reads @files in its native encoding, even on JDKs
// whose default file charset is UTF-8. Fail rather than substitute '?' in paths.
class ArgEncoding {
    public static void main(String[] args) throws Exception {
        var text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(System.in.readAllBytes()));
        var charset = Charset.forName(System.getProperty("native.encoding"));
        try {
            var bytes = charset.newEncoder().encode(text.duplicate());
            // MS932 accepts U+00A5 but decodes its byte as a path separator.
            if (!text.equals(charset.newDecoder().decode(bytes.duplicate()))) {
                throw new CharacterCodingException();
            }
            try (var output = Files.newOutputStream(Path.of(args[0]), StandardOpenOption.CREATE_NEW)) {
                output.write(bytes.array(), bytes.position(), bytes.remaining());
            }
        } catch (CharacterCodingException e) {
            System.err.println("Java argument cannot be represented losslessly in Windows encoding " + charset);
            System.exit(1);
        }
    }
}
