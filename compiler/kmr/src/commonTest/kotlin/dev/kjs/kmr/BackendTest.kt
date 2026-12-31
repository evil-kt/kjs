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

    @Test fun assignmentsAreCheckedOnEveryPath() {
        fun reject(source: String, code: String) {
            val error = assertFailsWith<dev.evilkt.kmr.ir.IrCompilationException> {
                compileToEsm(mapOf("Flow.kt" to source))
            }
            assertContains(error.message!!, "[$code]")
        }
        reject("fun f(b: Boolean): Int { val x: Int; if (b) x = 1; return x }", "UNINITIALIZED_VARIABLE")
        reject("fun f(): Int { val x: Int; x = 1; x = 2; return x }", "VAL_REASSIGNMENT")
        reject("fun f(a: String?): Int { var x = a; if (x != null) { x = null; return x.length }; return 0 }", "UNSAFE_CALL")
    }

    @Test fun escapeCodeUnitsWithoutEscapingOutOfTheJsLiteral() {
        assertEquals("\"a\\\"\\\\\\n\\u2028\\ud800\"", quote("a\"\\\n\u2028\ud800"))
    }
}
