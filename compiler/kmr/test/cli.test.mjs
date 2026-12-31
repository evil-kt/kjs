import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const root = resolve(import.meta.dirname, "../../..")
const selfHosted = typeof WebAssembly === "undefined"
const run = (...args) => spawnSync(process.execPath, selfHosted ? ["--no-expose-wasm", ...args] : args, {cwd: root, env: {PATH: "/nonexistent"}, encoding: "utf8"})
const backend = !selfHosted ? "kmr" : process.env.KJS_TEST_KMR_FULL === "1" ? "kmr-full" : "kmr-js"
const kmr = (...args) => run("bin/kjs.mjs", "compile", "--backend="+backend, ...args)
function workspace(t) {
  const path = mkdtempSync(join(tmpdir(), "kjs-kmr-"))
  t.after(() => rmSync(path, {recursive: true, force: true}))
  return path
}
async function compile(t, text) {
  const dir = workspace(t)
  const file = join(dir, "Main.kt")
  const output = join(dir, "result.mjs")
  writeFileSync(file, text)
  const result = kmr(file, "-o", output)
  assert.equal(result.status, 0, result.stderr)
  return import(pathToFileURL(output))
}

test("cross-file Kotlin overloads, data classes and an executable ESM entry point", t => {
  const dir = workspace(t)
  const first = join(dir, "first.mjs")
  const second = join(dir, "second.mjs")
  const sample = "examples/kmr-esm"
  const a = kmr(sample, "-o", first)
  assert.equal(a.status, 0, a.stderr)
  const b = kmr(sample+"/src/Model.kt", sample+"/src/Main.kt", "--main", "-o", second)
  assert.equal(b.status, 0, b.stderr)
  assert.deepEqual(readFileSync(first), readFileSync(second))
  const result = run(first)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "user=KMR score=42\n")
})

test("captured locals, integer arithmetic, conditional jumps and default arguments", async t => {
  const m = await compile(t, `
    fun loop(limit: Int = 5): Int {
        var total = 0
        for (i in 1..limit) {
            if (i == 2) continue
            total += i
        }
        repeat(2) { total++ }
        return total
    }
    fun product(a: Int, b: Int) = a * b
    fun quotient(a: Int, b: Int) = a / b
    fun describe(n: Int?) = if (n == null) "missing" else "value=" + n
  `)
  assert.equal(m.loop(), 15)
  assert.equal(m.product(2147483647, 2147483647), 1)
  assert.equal(m.quotient(-7, 2), -3)
  assert.throws(() => m.quotient(4, 0))
  assert.equal(m.describe(null), "missing")
  assert.equal(m.describe(7), "value=7")
})

test("failed compilation does not overwrite an earlier result", t => {
  const dir = workspace(t)
  const input = join(dir, "Invalid.kt")
  const output = join(dir, "result.mjs")
  writeFileSync(output, "unchanged")
  writeFileSync(input, "fun bad() = missing(1)")
  const result = kmr(input, "-o", output)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /UNRESOLVED_REFERENCE/)
  assert.equal(result.stdout, "")
  assert.equal(readFileSync(output, "utf8"), "unchanged")
})

test("loop conditions see body locals, dynamic calls retain this, and property references capture their receiver", async t => {
  const m = await compile(t, `
    data class Item(val id: Int)
    fun ids() = listOf(Item(1), Item(2)).map(Item::id)
    fun dynamicCall(obj: dynamic): String {
        obj.value = obj.value + 1
        return obj.show() as String
    }
    fun loop(): Int {
        var sum = 0
        do {
            val before = sum
            sum++
            if (before == 0) continue
        } while (before < 3)
        return sum
    }
  `)
  assert.deepEqual(m.ids(), [1,2])
  const obj = {value:41, show() {return "value " + this.value}}
  assert.equal(m.dynamicCall(obj), "value 42")
  assert.equal(obj.value, 42)
  assert.equal(m.loop(), 4)
})

test("signed primitive arrays, UTF-8 ranges and Int bit operations", async t => {
  const m = await compile(t, `
    fun shift(x: Int, n: Int) = ((x ushr n) xor (x shl 3)) or (x shr n).inv()
    fun bytes(n: Int): ByteArray {
        val a = ByteArray(n) { it.toByte() }
        val copy = a.copyOf(n + 2)
        for (i in n - 1 downTo 0) copy[i] = (a[i].toInt() xor 255).toByte()
        return copy.copyOfRange(0, n + 1)
    }
    fun text(data: ByteArray) = data.decodeToString(1, data.size - 1)
  `)
  for (const n of [0, 1, 31, 32, 33]) {
    const x = -16777221
    assert.equal(m.shift(x,n), ((x >>> n) ^ (x << 3)) | ~(x >> n))
  }
  assert.deepEqual(m.bytes(3), Int8Array.of(-1,-2,-3,0))
  assert.equal(m.text(new Int8Array(Buffer.from(".文本."))), "文本")
})

test("delegated locals, evaluation order, escapes and generated JS helper names", async t => {
  const m = await compile(t, `
    import kotlin.reflect.KProperty
    class Cell(var n: Int) {
        operator fun getValue(owner: Any?, property: KProperty<*>) = n
        operator fun setValue(owner: Any?, property: KProperty<*>, value: Int) { n = value }
    }
    fun delegated(): Int {
        var a by Cell(2)
        a = a * 4
        return a
    }
    fun pair(a: Int, b: Int) = a * 10 + b
    fun order(): Int {
        var n = 1
        return pair(b = n++, a = n++)
    }
    fun escaped() = "a\\"b\\\\c\\n"
  `)
  assert.equal(m.delegated(), 8)
  assert.equal(m.order(), 21)
  assert.equal(m.escaped(), 'a"b\\c\n')
})

test("interface delegation forwards members and respects overrides", async t => {
  const m = await compile(t, `
    interface Delegate {
        val value: Int
        fun count(delta: Int): Int
        fun title(): String
    }
    class Base(override val value: Int) : Delegate {
        override fun count(delta: Int): Int = value + delta
        override fun title() = "base"
    }
    class Wrapper(val wrapped: Delegate) : Delegate by wrapped {
        override fun title() = "override"
    }
    fun result(): String {
        val wrapper = Wrapper(Base(20))
        return wrapper.title() + ":" + (wrapper.value + wrapper.count(2))
    }
  `)
  assert.equal(m.result(), "override:42")
})

test("delayed assignment, callable names, enum constructors and imported members", async t => {
  const m = await compile(t, `
    package sample
    import sample.Settings.offset
    object Settings { val offset = 40 }
    enum class Choice(val code: Int, vararg val words: String) {
        FIRST(1, "a", "b"), SECOND(2);
        companion object { fun parse(s: String): Choice = valueOf(s) }
    }
    class Reader {
        fun pick(name: String): Int {
            val n: Int
            if (name == "FIRST") n = Choice.parse(name).words.size else n = 1
            return offset + n
        }
        fun label(): String = ::pick.name
    }
    typealias Selector = Reader
    fun value(name: String): Int = Selector().pick(name)
    fun label(): String = Reader().label()
    fun size(a: String?): Int {
        var s = a
        var total = 0
        while (s != null) {
            total += s.length
            s = null
        }
        return total
    }
  `)
  assert.equal(m.value("FIRST"),42)
  assert.equal(m.value("SECOND"),41)
  assert.equal(m.label(),"pick")
  assert.equal(m.size(null),0)
  assert.equal(m.size("KMR"),3)
})

test("provideDelegate and lazy initialize the property once", async t => {
  const m = await compile(t, `
    import kotlin.reflect.KProperty
    class Cell(val name: String) {
        operator fun getValue(o: Any?, p: KProperty<*>) = name
    }
    object Provider {
        operator fun provideDelegate(o: Any?, p: KProperty<*>) = Cell(p.name)
    }
    val key by Provider
    var count = 0
    val memo by lazy(LazyThreadSafetyMode.PUBLICATION) { count++; key }
    fun read() = memo + count
  `)
  assert.equal(m.read(),"key1")
  assert.equal(m.read(),"key1")
})

test("FIR-style builders keep list state per instance and check lateinit reads", async t => {
  const m = await compile(t, `
    open class Parent(val offset: Int = 41, val delta: Int = 3)
    class Builder : Parent(delta = 1) {
        lateinit var name: String
        val seen: MutableList<String> = []
        fun render() = name + (offset + delta)
    }
    fun use(): String {
        val first = Builder()
        first.seen.add("one")
        first.name = "item"
        val second = Builder()
        return first.render() + "/" + second.seen.size
    }
    fun uninitialized() = Builder().render()
  `)
  assert.equal(m.use(), "item42/0")
  assert.throws(() => m.uninitialized(), /lateinit property name has not been initialized/)
})

test("secondary constructors, class literals and anonymous visitor state", async t => {
  const m = await compile(t, `
    class Key {
        val value: String
        val start: Int = 1
        constructor(value: String) { this.value = value }
        constructor(value: Int) { this.value = value.toString() }
    }
    abstract class Visitor { abstract fun visit(): Int }
    fun run(): String {
        val key = Key(42)
        val visitor = object : Visitor() {
            private var calls = 0
            override fun visit(): Int { calls++; return calls }
        }
        return key::class.simpleName.orEmpty() + "/" + key.value + "/" + (key.start + visitor.visit() + visitor.visit())
    }
  `)
  assert.equal(m.run(),"Key/42/4")
})
test("local lateinit, primitive delegates and absent enum arguments", async t => {
  const m = await compile(t, `
    enum class Target(alias: String? = null) {
        ALL, OTHER("explicit");
        val label = alias ?: name.lowercase()
    }
    class Flag {
        var present: Boolean by kotlin.properties.Delegates.notNull()
    }
    fun result(): String {
        lateinit var name: String
        val flag = Flag()
        flag.present = true
        listOf(Target.ALL).forEach { name = it.label }
        return name + "/" + Target.OTHER.label + "/" + flag.present
    }
  `)
  assert.equal(m.result(),"all/explicit/true")
})

test("context arguments, unbound method references, backing fields and inherited defaults", async t => {
  const m = await compile(t, `
    class Scope(val number: Int)
    context(c: Scope)
    fun Int.incBy(x: Int) = this + x + c.number
    context(c: Scope)
    fun answer() = 1.incBy(1)
    fun contextual() = with(Scope(40)) { answer() }
    open class A(val n: Int) {
        open fun score(text: String, bonus: Int = n + text.length) = bonus
    }
    class B : A(40) {
        override fun score(text: String, bonus: Int) = bonus
    }
    fun fromOverride() = B().score("hi")
    class Box {
        var n: Int = 0
            set(value) { field = value + 1 }
        fun add(x: Int) = n + x
    }
    fun applyOp(f: (Box, Int) -> Int): Int {
        val box = Box()
        box.n = 39
        return f(box,2)
    }
    fun unbound() = applyOp(Box::add)
  `)
  assert.equal(m.contextual(),42)
  assert.equal(m.fromOverride(),42)
  assert.equal(m.unbound(),42)
})
