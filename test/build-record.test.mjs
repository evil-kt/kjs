import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync, utimesSync, statSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { buildRecord, contentKey } from "../tool/build-record.mjs"

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "kjs-build-record-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const paths = ["index.kt", "compiler.jar", "index.klib", "index.mjs", "index.d.mts", "stamp"]
    .map(name => join(root, name))
  paths.slice(0, -1).forEach(path => writeFileSync(path, "old"))
  const inputs = paths.slice(0, 2)
  const outputs = paths.slice(2, 5)
  const stamp = paths.at(-1)
  const record = () => buildRecord(stamp, () => contentKey(inputs), () => outputs)
  return { inputs, outputs, stamp, record }
}

test("每项源码、工具链和产物均检查实际内容，同长度、同修改时间也不能漏掉", t => {
  const { inputs, outputs, stamp, record } = fixture(t)
  assert.equal(record().matches(), false)
  record().publish()
  for (const path of [...inputs, ...outputs]) {
    const { atime, mtime } = statSync(path)
    writeFileSync(path, "new")
    utimesSync(path, atime, mtime)
    assert.equal(record().matches(), false)
    writeFileSync(path, "old")
    assert.equal(record().matches(), true)
  }
  outputs.push(inputs.shift())
  assert.equal(record().matches(), false)
  writeFileSync(stamp, "bad")
  assert.equal(record().matches(), false)
})

test("缺件和编译期间的修改不会覆盖上一次有效记录", t => {
  const { inputs, outputs, stamp, record } = fixture(t)
  record().publish()
  const saved = readFileSync(stamp, "utf8")
  const pending = record()
  writeFileSync(inputs[0], "new")
  assert.throws(() => pending.publish(), /输入发生变化/)
  assert.equal(readFileSync(stamp, "utf8"), saved)
  writeFileSync(inputs[0], "old")
  rmSync(outputs[1])
  assert.equal(record().matches(), false)
  assert.throws(() => record().publish(), /ENOENT/)
  assert.equal(readFileSync(stamp, "utf8"), saved)
})
