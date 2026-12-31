import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { unzipSync } from "fflate"

// Only the extracted files and node itself are visible through the CLI's
// inputs. The working directory has no package.json or Kotlin installation.
test("standalone ZIP compiles Kotlin and imports an ESM binding without Java", t => {
  const zip = resolve(import.meta.dirname, "../build/distributions/kjs-kmr-wasm.zip")
  const files = unzipSync(readFileSync(zip))
  const root = mkdtempSync(join(tmpdir(), "kmr compiler "))
  t.after(() => rmSync(root, {recursive:true, force:true}))
  for (const [name, contents] of Object.entries(files)) {
    assert.doesNotMatch(name, /[\\/]|\.jar$|\.class$/)
    writeFileSync(join(root, name), contents)
  }
  const headers = Object.keys(unzipSync(files["stdlib-headers.klib"]))
  assert.ok(headers.some(p => p.endsWith(".knm")))
  assert.ok(!headers.some(p => p.includes("/ir/")))
  writeFileSync(join(root, "platform.mjs"), 'export function marker(n) { return "ESM " + n }')
  writeFileSync(join(root, "Platform.kt"), `
    @file:JsModule("./platform.mjs")
    package demo
    external fun marker(value: Int): String
  `)
  writeFileSync(join(root, "Use.kt"), 'package demo\nfun main() { println(marker(6 * 7)) }')
  function run(...args) {
    const r = spawnSync(process.execPath, args, {cwd:root, env:{PATH:"/nonexistent"}, encoding:"utf8"})
    assert.equal(r.status, 0, r.stderr)
    return r.stdout
  }
  assert.equal(run("kjs-kmr-cli.mjs", "--check", "Use.kt", "Platform.kt"), "")
  run("kjs-kmr-cli.mjs", "--main", "-o", "entry.mjs", "Use.kt", "Platform.kt")
  assert.equal(run("entry.mjs"), "ESM 42\n")
})
