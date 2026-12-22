import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { build } from "../lib/build.js"

test("clean build, cross-language calls, diagnostics and rebuild", async t => {
  const root = mkdtempSync(join(tmpdir(), "kjs project-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of ["src", "kjs.json", "package.json"]) {
    cpSync(new URL("../example/" + file, import.meta.url), join(root, file), { recursive: true })
  }
  const src = name => join(root, "src", name)
  const dist = name => join(root, "dist", name)
  const kt = src("Parity.kt")
  const ts = src("odd.ts")
  const read = path => readFileSync(path, "utf8")
  const originalKt = read(kt)

  await build(root)
  const api = await import(pathToFileURL(dist("parity.mjs")).href)
  const { odd } = await import(pathToFileURL(dist("odd.js")).href)
  for (let n = 0; n <= 100; n++) {
    assert.equal(api.even(n), n % 2 === 0)
    assert.equal(odd(n), n % 2 === 1)
    assert.equal(api.describe(n), n % 2 ? "odd" : "even")
  }
  assert.equal(api.displayProfile(), "Ada #42")
  const ada = new api.User("Ada")
  assert.equal(api.roundTrip(ada), ada)
  assert.match(read(join(root, ".kjs/generated/odd.ts.kt")), /echo\(user: demo.User\): demo.User/)
  assert.match(read(dist("parity.d.mts")), /function even\(n: number\): boolean/)
  const oldJs = read(dist("parity.mjs"))

  await t.test("Kotlin rejects the wrong argument type for a TS export", async () => {
    appendFileSync(kt, '\nfun bad() = odd("not a number")\n')
    await assert.rejects(build(root), /argument type mismatch.*Double/i)
    assert.equal(read(dist("parity.mjs")), oldJs)
    writeFileSync(kt, originalKt)
  })

  await t.test("Kotlin rejects the wrong result type and keys omitted by Pick", async () => {
    const fields = src("Fields.kt")
    const original = read(fields)
    appendFileSync(fields, `
      fun wrongResult(): String = read(summary(), SummaryKey.id)
      fun omitted() = read(summary(), SummaryKey.active)
      fun plainString() = read(summary(), "name")
    `)
    await assert.rejects(build(root), error => {
      assert.match(error.message, /mismatch.*(?:String.*Double|Double.*String)/i)
      assert.match(error.message, /unresolved reference.*active/i)
      assert.match(error.message, /mismatch.*SummaryKey/i)
      return true
    })
    assert.equal(read(dist("parity.mjs")), oldJs)
    writeFileSync(fields, original)
  })

  await t.test("TS checks against the newly generated Kotlin declaration", async () => {
    writeFileSync(kt, originalKt.replace("fun describe(n: Double): String = label(even(n))",
      "fun describe(n: String): String = n"))
    await assert.rejects(build(root), /main\.ts.*TS2345/)
    assert.equal(read(dist("parity.mjs")), oldJs)
    writeFileSync(kt, originalKt)
  })

  await t.test("a new export is usable after rebuilding both languages", async () => {
    const config = JSON.parse(read(join(root, "kjs.json")))
    config.bindings["utils/data.mts"] = "demo.data"
    writeFileSync(join(root, "kjs.json"), JSON.stringify(config))
    mkdirSync(src("utils"))
    writeFileSync(src("utils/data.mts"), `
      import type { User } from "../parity.mjs"
      export async function fetchUser(when: User): Promise<User | null> { return when }
    `)
    appendFileSync(ts, `
      export interface Info { readonly text: string }
      export function summarize(xs: number[], f: (n: number) => string, prefix?: string): Info {
        return { text: (prefix ?? "default:") + xs.map(f).join(",") }
      }
    `)
    appendFileSync(kt, `
      @JsExport
      fun summary(): String = demo.ts.summarize(arrayOf(1.0, 2.0), { describe(it) }).text

      @JsExport
      fun load(user: User): kotlin.js.Promise<User?> = demo.data.fetchUser(user)
    `)
    await build(root)
    const result = execFileSync(process.execPath, ["--input-type=module", "-e",
      'import { summary, load, User } from "./parity.mjs"; const u = new User("Ada"); console.log(summary(), (await load(u)) === u)',
    ], { cwd: dist("."), encoding: "utf8" })
    assert.equal(result.trim(), "default:odd,even true")
  })
})
