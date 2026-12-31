package dev.kjs.kmr

import dev.evilkt.kmr.ir.compileToIr
import dev.evilkt.kmr.resolve.LibraryPlatform
import kotlin.test.*
import org.jetbrains.kotlin.ir.util.dump

class BackendTest {
    @Test fun independentEmissionsLeaveTheInputGraphIntact() {
        val sources = mapOf("Main.kt" to "fun answer() = 42")
        val module = compileToIr(sources, "test", LibraryPlatform.JS)
        val before = module.dump()
        val first = emitEsm(module)
        assertEquals(before, module.dump())
        assertEquals(first, emitEsm(module))
        assertEquals(first, compileToEsm(sources))
        assertContains(first, "return 42;")
        assertFalse("__iterator" in first)
    }

    @Test fun unsupportedCallsFailAtTheKotlinLocation() {
        val error = assertFailsWith<BackendException> {
            compileToEsm(mapOf("Input.kt" to "suspend fun deferred() = 42"))
        }
        assertContains(error.message!!, "Input.kt:1:")
        assertContains(error.message!!, "KMR_JS_UNSUPPORTED")
    }

    @Test fun escapeCodeUnitsWithoutEscapingOutOfTheJsLiteral() {
        assertEquals("\"a\\\"\\\\\\n\\u2028\\ud800\"", quote("a\"\\\n\u2028\ud800"))
    }
}
