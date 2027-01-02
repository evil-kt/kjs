import assert from "node:assert/strict"
import test from "node:test"
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { pathToFileURL } from "node:url"
import { developmentSession } from "../tool/index.mjs"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kjs-host "))
  const src = join(root, "src")
  mkdirSync(src)
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "host", type: "module" }))
  writeFileSync(join(root, "kotlin.json"), JSON.stringify({ name: "host", platform: "browser" }))
  const source = join(src, "Value.kt")
  const put = n => writeFileSync(source, "fun added(i: Int): Int = i + " + n)
  let session
  const edit = () => session.build({ startupCache: true, timestamp: Date.now() })
  const start = async () => {
    await session?.close()
    session = developmentSession(root)
    return session.build({ startupCache: true })
  }
  t.after(async () => {
    await session?.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 4 })
  })
  return { root, src, source, out: join(root, ".kjs", "dev"), put, start, edit }
}

test("在预热读取输入后保存，失败的预热不影响排队编辑和下一轮增量", async t => {
  const { root, out, put, start, edit } = fixture(t)
  put(1)
  assert.equal((await start()).stats.mode, "cold")
  assert.equal((await start()).stats.mode, "snapshot")
  // 立即写入可能只触发 warmKey 不匹配。等到预热已经选定输入，确保覆盖中途变更。
  const cache = join(root, ".kjs")
  const started = () => readdirSync(cache).some(name =>
    name.startsWith("ic-") && existsSync(join(cache, name, "export-sources")))
  const deadline = Date.now() + 30000
  while (!started() && Date.now() < deadline) await sleep(10)
  assert.ok(started(), "预热未启动")
  const file = join(out, "kotlin_host", "Value.mjs")
  put(2)
  assert.equal((await edit()).changed, true)
  assert.match(readFileSync(file, "utf8"), /\+ 2/)
  put(3)
  assert.equal((await edit()).stats.mode, "incremental")
  assert.match(readFileSync(file, "utf8"), /\+ 3/)
})

test("重启时重新生成损坏的声明，并允许删除和恢复最后一个源文件", async t => {
  const { out, source, put, start, edit } = fixture(t)
  put(1)
  await start()
  const file = join(out, "host.d.mts")
  const expected = readFileSync(file, "utf8")
  writeFileSync(file, "broken")
  assert.equal((await start()).stats.mode, "cold")
  assert.equal(readFileSync(file, "utf8"), expected)
  rmSync(source)
  const removed = await edit()
  assert.equal(removed.stats.mode, "incremental")
  assert.equal(existsSync(join(out, "kotlin_host", "Value.mjs")), false)
  assert.ok(!("added" in await import(pathToFileURL(removed.js))))
  put(2)
  assert.equal((await edit()).stats.mode, "incremental")
  assert.equal(readFileSync(file, "utf8"), expected)
})

test("增量发布前恢复未参与编译的残缺模块，重启命中的快照可立即执行", async t => {
  const { src, out, put, start, edit } = fixture(t)
  put(1)
  writeFileSync(join(src, "Other.kt"), "fun other(): Int = 42")
  await start()
  const other = join(out, "kotlin_host", "Other.mjs")
  const expected = readFileSync(other, "utf8")
  rmSync(other)
  put(2)
  await edit()
  assert.equal(readFileSync(other, "utf8"), expected)
  writeFileSync(other, "broken")
  put(3)
  assert.equal((await edit()).stats.resync, true)
  assert.equal(readFileSync(other, "utf8"), expected)
  // 源码未变也要修复损坏的输出。修复后应恢复普通的逐文件更新。
  rmSync(other)
  assert.equal((await edit()).changed, true)
  assert.equal(readFileSync(other, "utf8"), expected)
  assert.equal((await edit()).changed, false)
  put(4)
  const updated = await edit()
  assert.equal(updated.changedModules.length, 1)
  assert.ok(updated.changedModules[0].endsWith("Value.mjs"))
  const snapshot = await start()
  assert.equal(snapshot.stats.mode, "snapshot")
  const api = await import(pathToFileURL(snapshot.js))
  assert.equal(api.other(), 42)
  assert.equal(api.added(1), 5)
})
