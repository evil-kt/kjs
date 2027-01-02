import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { zipSync } from "fflate"
import { inspectLibrary } from "../lib/packages.js"
import { runtimeDir, runtimePackage } from "../lib/runtime-packages.js"
import { sourceTracker } from "../tool/live-modules.mjs"
import { splitStdlib, verifyImports } from "../tool/stdlib.mjs"

test("标准库内容摘要的输入在分支切换后仍须使用 LF", () => {
  const repo = join(import.meta.dirname, "..")
  const dir = join(repo, "compiler/stdlib")
  const files = fs.readdirSync(dir).filter(name => name.endsWith(".kt") || name === "sources.json")
  for (const file of [...files.map(name => join(dir, name)), join(repo, "toolchain.lock.json")]) {
    assert.ok(!fs.readFileSync(file).includes("\r\n"), file + " 含有 CRLF，请按 .gitattributes 重新检出为 LF")
  }
})

// Windows 可以在同一个时钟刻度内完成多次等长写入。固定一次 stat 结果，
// 让测试无需依赖机器负载、磁盘速度或人为延迟。
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "kjs-stamp-")))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return { root, freeze(file) {
    if (process.platform !== "win32") return
    const stat = fs.statSync
    const first = stat(file, { bigint: true })
    const mock = t.mock.method(fs, "statSync", (path, options) =>
      path === file && options?.bigint ? first : stat(path, options))
    syncBuiltinESMExports()
    t.after(() => { mock.mock.restore(); syncBuiltinESMExports() })
  } }
}

test("同一时间戳的 KLIB 替换会刷新模块名和摘要", t => {
  const { root, freeze } = fixture(t)
  const file = join(root, "api.klib")
  const put = name => fs.writeFileSync(file, zipSync({
    "default/manifest": Buffer.from("unique_name=" + name + "\nbuiltins_platform=JS")
  }, { level: 0 }))
  put("first")
  freeze(file)
  const before = inspectLibrary(file)
  put("other")
  const after = inspectLibrary(file)
  assert.equal(after.module, "other")
  assert.notEqual(after.sha256, before.sha256)
})

test("同一时间戳的托管包改写不能通过离线校验", async t => {
  const { root, freeze } = fixture(t)
  const spec = { name: "@evil-kt/stdlib", version: "test", sha512: "test",
    files: { "runtime.js": createHash("sha256").update("first").digest("hex") } }
  const dir = runtimeDir(root, spec)
  fs.mkdirSync(dir, { recursive: true })
  const file = join(dir, "runtime.js")
  fs.writeFileSync(file, "first")
  freeze(file)
  const old = process.env.KJS_OFFLINE
  process.env.KJS_OFFLINE = "1"
  t.after(() => {
    if (old === undefined) delete process.env.KJS_OFFLINE
    else process.env.KJS_OFFLINE = old
  })
  assert.equal(await runtimePackage(root, root, spec), dir)
  fs.writeFileSync(file, "other")
  await assert.rejects(runtimePackage(root, root, spec), /integrity check failed/)
})

test("同一时间戳的运行时替换会使已检查的导入失效", t => {
  const { root, freeze } = fixture(t)
  const runtime = { name: "@evil-kt/stdlib", version: "test", js: join(root, "runtime.js") }
  const cache = {}
  fs.writeFileSync(join(root, "app.mjs"), 'import {first} from "./' + splitStdlib + '"')
  const put = name => fs.writeFileSync(runtime.js, "var " + name + "; export {" + name + "}")
  put("first")
  freeze(runtime.js)
  verifyImports(runtime, root, cache)
  put("other")
  assert.throws(() => verifyImports(runtime, root, cache), /lacks Kotlin\/JS symbol first/)
  put("first")
  verifyImports(runtime, root, cache)
})

test("编译后复核能发现同一时间戳的等长源码改写", t => {
  const { root, freeze } = fixture(t)
  const file = join(root, "A.kt")
  fs.writeFileSync(file, "val x=1")
  freeze(file)
  const scan = sourceTracker([{ dir: root }])
  const before = scan()
  fs.writeFileSync(file, "val x=2")
  const after = scan({ verify: false })
  assert.deepEqual(after.changed, [file])
  assert.notEqual(after.key, before.key)
  assert.equal(scan().key, after.key)
})
