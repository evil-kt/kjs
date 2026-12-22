package dev.kjs.query

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.StandardProtocolFamily
import java.net.UnixDomainSocketAddress
import java.nio.ByteBuffer
import java.nio.channels.SelectionKey
import java.nio.channels.Selector
import java.nio.channels.SocketChannel
import java.util.concurrent.CancellationException

internal class InferenceProblem(message: String, cause: Throwable? = null) : IOException(message, cause)

// Bound the entire exchange (including connect and write), and yield to IDEA
// cancellation even when the JS thread is inside a slow checker operation.
internal class TypeTransport(private val endpoint: String?, private val checkCancelled: () -> Unit,
                             private val timeoutMs: Long = 2000) {
    fun check() {
        checkCancelled()
        if (Thread.currentThread().isInterrupted) throw CancellationException("TS inference cancelled")
    }

    fun exchange(request: String): TsType {
        val address = UnixDomainSocketAddress.of(endpoint ?: throw InferenceProblem("Missing TS service endpoint"))
        val output = ByteBuffer.wrap(request.toByteArray())
        if (output.remaining() > 65536) throw InferenceProblem("TS request exceeds 64 KiB")
        val deadline = System.nanoTime() + timeoutMs * 1_000_000L
        val response = ByteArrayOutputStream()
        val input = ByteBuffer.allocate(4096)
        SocketChannel.open(StandardProtocolFamily.UNIX).use { channel ->
            channel.configureBlocking(false)
            Selector.open().use { selector ->
                val connected = channel.connect(address)
                val key = channel.register(selector, if (connected) SelectionKey.OP_WRITE else SelectionKey.OP_CONNECT)
                while (true) {
                    check()
                    val left = deadline - System.nanoTime()
                    if (left <= 0) throw InferenceProblem("TS inference timed out after $timeoutMs ms")
                    if (selector.select((left / 1_000_000L).coerceIn(1L, 50L)) == 0) continue
                    selector.selectedKeys().clear()
                    when {
                        key.isConnectable -> if (channel.finishConnect()) key.interestOps(SelectionKey.OP_WRITE)
                        key.isWritable -> {
                            channel.write(output)
                            if (!output.hasRemaining()) key.interestOps(SelectionKey.OP_READ)
                        }
                        key.isReadable -> {
                            val n = channel.read(input)
                            if (n < 0) break
                            response.write(input.array(), 0, n)
                            input.clear()
                            if (response.size() > 262144) throw InferenceProblem("TS response exceeds 256 KiB")
                        }
                    }
                }
            }
        }
        check()
        if (response.size() == 0) throw InferenceProblem("Empty TS response")
        val result = try { TsType.decode(response.toString(Charsets.UTF_8)) }
            catch (e: IllegalArgumentException) { throw InferenceProblem("Malformed TS response", e) }
        if (result.kind == "failure") throw InferenceProblem("TS checker failed: " + result.text)
        return result
    }
}
