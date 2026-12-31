package dev.kjs.kmr

import org.jetbrains.kotlin.ir.declarations.IrSimpleFunction
import org.jetbrains.kotlin.ir.expressions.IrCall

/** Runtime operations emitted with the module. They are independent of the
 * Wasm compiler and do not require a Kotlin installation on the JS host. */
internal class Runtime {
    fun source(): String = """
function __fail(message) { throw new Error(String(message)); }
function __check(x, lazy, fallback) { if (!x) __fail(lazy ? lazy() : fallback); }
function __notNull(x, lazy) { return x != null ? x : __fail(lazy ? lazy() : "Required value was null."); }
function __let(x, f) { return f(x); }
function __also(x, f) { f(x); return x; }
function __take(x, f, whenTrue) { return f(x) === whenTrue ? x : null; }
function __repeat(n, f) { if (n < 0) __fail("Negative count"); for (let i=0; i<n; i++) f(i); }
function __div(a, b) { return b === 0 ? __fail("Division by zero") : (a / b) | 0; }
function __rem(a, b) { return b === 0 ? __fail("Division by zero") : a % b; }
function __int(x) { return x > 2147483647 ? 2147483647 : x < -2147483648 ? -2147483648 : x | 0; }
function __compare(a, b) { return a === b ? 0 : a == null ? -1 : b == null ? 1 : a < b ? -1 : 1; }
function __str(x) {
  if (x === undefined) return "kotlin.Unit";
  if (Array.isArray(x)) return "[" + x.map(__str).join(", ") + "]";
  return String(x);
}
function __eq(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (a.__equals) return a.__equals(b);
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v,i) => __eq(v,b[i]));
}
function __hash(x) {
  if (x == null) return 0;
  if (x.__hash) return x.__hash();
  if (typeof x === "number") return x | 0;
  if (typeof x === "boolean") return x ? 1231 : 1237;
  if (typeof x === "bigint") return Number(BigInt.asIntN(32, x ^ (x >> 32n)));
  if (Array.isArray(x)) return x.reduce((h, v) => (Math.imul(h, 31) + __hash(v))|0, 1);
  const s=String(x);
  let h=0;
  for (let i=0; i<s.length; i++) h=(Math.imul(h,31) + s.charCodeAt(i))|0;
  return h;
}
function __array(size, init) { return Array.from(new Array(size), (_, i) => init(i)); }
function __range(first, end, inclusive) {
  const last = inclusive ? end : end - 1;
  return { first, last, *[Symbol.iterator]() { for (let i=first; i<=last; i++) yield i; } };
}
function __iterator(xs) {
  const iterator = xs[Symbol.iterator]();
  let row;
  return {
    hasNext() { return !(row ??= iterator.next()).done; },
    next() { if (!this.hasNext()) __fail("Iterator exhausted"); const v=row.value; row=null; return v; }
  };
}
""".trimIndent()
}

internal fun Body.collection(call: IrCall, target: IrSimpleFunction, owner: String, name: String,
                             args: List<String>): String? {
    val a = args.getOrNull(0) ?: "undefined"
    val b = args.getOrNull(1) ?: "undefined"
    val rest = args.drop(1).joinToString()
    return when (name) {
        "<get-size>" -> "($a).length"
        "iterator" -> "__iterator($a)"
        "hasNext", "next" -> "($a).$name()"
        "until" -> "__range($a, $b, false)"
        "contains" -> if (owner == "kotlin.ranges.IntRange") "((r,x)=>r.first<=x&&x<=r.last)($a, $b)" else "($a).includes($b)"
        "get" -> "($a)[$b]"
        "set" -> "(($a)[$b] = ${args[2]})"
        "emptyList" -> "[]"
        "listOf", "mutableListOf", "arrayListOf" -> if (target.parameters.firstOrNull()?.varargElementType == null)
            "[${args.joinToString()}]" else "($a ?? [])"
        "map", "filter", "forEach" -> "Array.from($a).$name($b)"
        "isEmpty" -> "(($a).length === 0)"
        "isNotEmpty" -> "(($a).length !== 0)"
        else -> null
    }
}
