import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;

// The Windows JDK launcher reads @files in its native encoding, even on JDKs
// whose default file charset is UTF-8. Fail rather than substitute '?' in paths.
class ArgEncoding {
    public static void main(String[] args) throws Exception {
        var text = StandardCharsets.UTF_8.decode(ByteBuffer.wrap(System.in.readAllBytes()));
        var charset = Charset.forName(System.getProperty("native.encoding"));
        try {
            var bytes = charset.newEncoder().encode(text);
            System.out.write(bytes.array(), bytes.position(), bytes.remaining());
        } catch (CharacterCodingException e) {
            System.err.println("Java argument cannot be represented in Windows encoding " + charset);
            System.exit(1);
        }
    }
}
