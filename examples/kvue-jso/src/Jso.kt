package demo

import com.IceCreamQAQ.KVUE.`fun`.jso as kvueJso
import dev.kjs.JsSignature
import dev.kjs.jsinfer

// The existing KVUE KLIB owns the JS implementation. Only its type contract
// is added here. Kotlin Pair arguments are read as tuples by the TS checker.
@JsSignature("""
    <const P extends readonly (readonly [string, unknown])[]>
    (...pairs: P): { [E in P[number] as E[0]]: E[1] }
""")
fun jso(vararg pairs: Pair<dynamic, dynamic>): jsinfer = kvueJso(*pairs)
