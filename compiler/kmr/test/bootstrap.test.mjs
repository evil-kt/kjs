import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, mkdirSync, writeFileSync } from "node:fs"
import { resolve, join } from "node:path"
import { pathToFileURL } from "node:url"
import { compileKotlin } from "../build/compiler/kjs-kmr.mjs"

// A small bootstrap test: compile two real code generators, run them as
// JavaScript and import the ES module they produce. No generated code snapshots.
test("the backend compiles its own numeric and string-literal emitters", async () => {
  const src = resolve(import.meta.dirname, "../src/commonMain/kotlin/dev/kjs/kmr")
  const output = resolve(import.meta.dirname, "../build/bootstrap")
  mkdirSync(output, {recursive: true})
  const paths = ["Literals.kt", "Numbers.kt"]
  const texts = paths.map(name => readFileSync(join(src, name), "utf8"))
  paths.push("Probe.kt")
  texts.push(`
    package dev.kjs.kmr

    fun emitFixture(label: String): String {
        val int = "kotlin.Int"
        val multiply = requireNotNull(numericExpression(int, "times", int, listOf("left", "right"), listOf(int, int)))
        return "export const label = " + quote(label) + ";\\nexport const product = (left, right) => " + multiply + ";\\n"
    }
  `)
  const emitter = join(output, "emit.mjs")
  writeFileSync(emitter, compileKotlin("emit", paths, texts, [], false))
  const {emitFixture} = await import(pathToFileURL(emitter))
  const label = "KMR 🚀 \\ \"\n\t\u0000\u2028\ud800"
  const next = join(output, "fixture.mjs")
  writeFileSync(next, emitFixture(label))
  const fixture = await import(pathToFileURL(next))
  assert.equal(fixture.label, label)
  assert.equal(fixture.product(6, 7), 42)
  assert.equal(fixture.product(0x7fffffff, 0x7fffffff), 1)
})
