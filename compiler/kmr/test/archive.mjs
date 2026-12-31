import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate"
import { readArchive } from "../build/bootstrap-js/archive.mjs"
import { compileKotlin } from "../build/bootstrap-js/kjs-kmr.mjs"

const headers = join(import.meta.dirname, "../build/bootstrap-js/headers")

test("the self-hosted reader agrees byte for byte with an independent ZIP decoder", () => {
  const libs = readdirSync(headers).filter(f => f.endsWith(".klib"))
  assert.ok(libs.includes("kmr-frontend.klib"))
  for (const file of libs) {
    const bytes = readFileSync(join(headers,file))
    const entries = unzipSync(bytes)
    const [name, fragments] = readArchive(new Int8Array(bytes))
    assert.equal(name, /^unique_name=(.*)$/m.exec(strFromU8(entries["default/manifest"]))[1])
    const expected = new Map()
    for (const [path, data] of Object.entries(entries)) {
      if (!path.endsWith(".knm")) continue
      const pkg = path.split("/").at(-2).replace(/^package_|^root_package$/, "")
      if (!expected.has(pkg)) expected.set(pkg, [])
      expected.get(pkg).push(new Int8Array(data))
    }
    assert.ok(expected.size > 0, file)
    assert.deepEqual(new Map(fragments), expected, file)
  }
})

test("stored entries, non-ASCII manifests and invalid KLIB input", () => {
  const payload = Uint8Array.of(21, 121, 195, 234, 254, 255)
  const bytes = Buffer.from(zipSync({
    "default/manifest":strToU8("builtins_platform=JS\r\nunique_name=示例\r\n"),
    "default/linkdata/root_package/0_.knm":payload,
    "default/ir/ignored":payload,
  }, {level:0}))
  const [name, fragments] = readArchive(new Int8Array(bytes))
  assert.equal(name,"示例")
  assert.deepEqual([...fragments], [["", [new Int8Array(payload)]]])
  const offset = bytes.indexOf(payload)
  assert.ok(offset >= 0)
  bytes[offset] ^= 1
  assert.throws(() => readArchive(new Int8Array(bytes)), /Corrupt KLIB entry/)
  assert.throws(() => compileKotlin("sample", ["A.kt"], ["fun a() = 42"], [bytes.toString("base64")]),
    /Corrupt KLIB entry/)
  assert.throws(() => readArchive(new Int8Array(10)), /Missing KLIB zip directory/)
})
