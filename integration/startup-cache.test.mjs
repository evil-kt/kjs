import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { developmentSession } from "../tool/index.mjs"

test("小型宿主校验缓存后能处理排队编辑，损坏的声明必须重新生成", async t => {
  const root = mkdtempSync(join(tmpdir(), "kjs-host "))
  const src = join(root, "src")
  mkdirSync(src)
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "host", type: "module" }))
  writeFileSync(join(root, "kotlin.json"), JSON.stringify({ name: "host", platform: "browser" }))
  const source = join(src, "Value.kt")
  const put = n => writeFileSync(source, "fun added(i: Int): Int = i + " + n)
  let session
  const start = async () => {
    await session?.close()
    session = developmentSession(root)
    return session.build({ startupCache: true })
  }
  t.after(async () => {
    await session?.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  })
  put(1)
  const first = await start()
  assert.equal(first.stats.mode, "cold")
  assert.equal((await start()).stats.mode, "snapshot")
  put(2)
  const updated = await session.build({ startupCache: true, timestamp: Date.now() })
  assert.equal(updated.changed, true)
  const out = join(root, ".kjs", "dev", "kotlin_host", "Value.mjs")
  assert.match(readFileSync(out, "utf8"), /\+ 2/)
  await session.close()
  session = undefined
  const file = join(root, ".kjs", "dev", "host.d.mts")
  const expected = readFileSync(file, "utf8")
  writeFileSync(file, "broken")
  assert.equal((await start()).stats.mode, "cold")
  assert.equal(readFileSync(file, "utf8"), expected)
})