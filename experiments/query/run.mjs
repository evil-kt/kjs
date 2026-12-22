import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { compileWithInference } from "./compiler.mjs"
import { bindings, root, updateBindings } from "./generate.mjs"

const moduleApi = updateBindings()
const work = mkdtempSync(join(root, "../../.kjs/query-"))
const out = join(work, "dist")
const sample = join(root, "demo/src/Query.kt")
try {
  async function compile(source, module, dest) {
    return compileWithInference(moduleApi, [source], module, work, dest)
  }
  await compile(sample, "queryDemo", out)
  const db = await import(pathToFileURL(join(out, "db.mjs")).href)
  const api = await import(pathToFileURL(join(out, "queryDemo.mjs")).href)
  const row = db.query("users", ["id", "name"])[0]
  assert.deepEqual(Object.keys(row), ["id", "name"])
  assert.equal(api.selectedUser(), "Ada #42")
  assert.equal(api.contact(), "ADA@EXAMPLE.ORG")
  assert.equal(api.orderLabel(), "A-17: 1299")
  assert.equal(api.genericCalls("Ada"), "ADA 3 3 3")
  assert.equal(api.signalEnabled(), true)
  assert.equal(api.callbackLabels(), "ada #42 ada@example.org")
  assert.equal(api.memberAndNpm(), "KVUE: UserProfile / KVUE: sample")
  assert.ok(!existsSync(join(work, "queryDemo.shapes.kt")))
  assert.doesNotMatch(readFileSync(join(out,"queryDemo.mjs"),"utf8"),/Shape_[0-9a-f]{24}|IrLinkageError/)
  assert.doesNotMatch(readFileSync(bindings, "utf8"), /onSave|fromKotlin|interface Shape_/)
  console.log("Node / Kotlin JS", row, api.selectedUser(), api.contact(), api.orderLabel(), api.genericCalls("Ada"))

  const invalid = join(work, "Invalid.kt")
  writeFileSync(invalid, readFileSync(sample, "utf8").replace("= user.name", "= user.email") + `
    fun typo() { query("users", arrayOf("missing")) }
    fun dynamicKeys(keys: Array<String>) { query("users", keys) }
    fun badOverload() = convert(true)
    fun badProperty() = named("live", true).absent
    fun wrongResult(): String = inspect(42.0).amount
    fun invalidIndex() = pick(named("live", true), "nope")
    fun badLambda() = select("users", arrayOf("name")) { it.email }
    fun badMember() = formatter("!").label(false)
    fun badNpm() = capitalize(123.0)
  `)
  await assert.rejects(compile(invalid, "invalid", join(work, "invalid")), error => {
    assert.match(error.message, /unresolved reference 'email'/i)
    assert.match(error.message, /TS2322.*missing/)
    assert.match(error.message, /TS2345.*string\[\]/)
    assert.match(error.message, /TS2769/)
    assert.match(error.message, /unresolved reference 'absent'/i)
    assert.match(error.message, /mismatch.*String.*Double/i)
    assert.match(error.message, /TS2345.*nope/)
    assert.equal(error.message.match(/unresolved reference 'email'/gi)?.length, 2, error.message)
    assert.match(error.message, /TS2345.*boolean.*string/i)
    assert.match(error.message, /TS2345.*number.*string/i)
    console.log("Expected diagnostics", error.message.split("\n").filter(l => l.includes("error:")))
    return true
  })
} finally {
  rmSync(work, { recursive: true, force: true })
}
