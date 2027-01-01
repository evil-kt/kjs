import assert from "node:assert/strict"
import test from "node:test"
import { normalize } from "node:path"
import { ranges, updateText } from "../tool/literals.mjs"
import { connect } from "../tool/hmr-client.mjs"

const path = normalize("/tmp/Two.kt")
const body = (title, subtitle, tag) => `class First { fun content() { span("${title}"); span("${subtitle}") } }
class Second { fun content() { span("${tag}") } }`
const src = body("A", "B", "C")
const row = (name, start, end) => [name, start, end, path.replaceAll("\\","/")].join("\t")
const boundary = src.indexOf("\n")
const index = [row("First", 0, boundary), row("Second", boundary + 1, src.length)].join("\n")
const slots = ["A", "B", "C"].reverse().map(v => {
  const offset = src.indexOf('"' + v + '"')
  return row(v, offset, offset + 3)
}).join("\n")
const current = text => new Map([[path, text]])
const snapshot = { sources: current(src), classes: ranges(index), slots: ranges(slots) }

test("IR literal changes use KLIB offsets across edits, UTF-16, multiple classes and reversions", () => {
  const next = body("读书📖", "", "last")
  const patch = updateText(snapshot, current(next))
  assert.deepEqual({ ...patch.values }, { A: "读书📖", B: "", C: "last" })
  const line = next.indexOf("\n")
  assert.equal(patch.index, [row("First", 0, line), row("Second", line + 1, next.length)].join("\n"))
  assert.deepEqual({ ...updateText(snapshot, current(body("A", "B", "book"))).values }, { C: "book" })
  const reverted = updateText(snapshot, current(src))
  assert.equal(reverted.index, index)
  assert.deepEqual(Object.keys(reverted.values), [])
})

test("expressions, templates, escapes and edits outside the IR ranges require Kotlin", () => {
  for (const changed of ['\\n', 'x\ny', '$variable', 'x" + "y', 'x\\', 'x" ); bad(); span("']) {
    assert.equal(updateText(snapshot, current(body(changed, "B", "C"))), null)
  }
  assert.equal(updateText(snapshot, current(src.replace("span", "strong"))), null)
  assert.equal(updateText(snapshot, current(src + "\n")), null)
  assert.equal(updateText({ ...snapshot, slots: new Map() }, current(body("changed", "", ""))), null)
})

test("initial loads and hot updates install text overrides before Vue resolves setup", () => {
  function linked(text) {
    let overrides
    const options = { setup: () => overrides?.A ?? "base" }
    return {
      __kjsSetText: values => { overrides = values },
      __kjsRevision: { scope: "test", shared: "same", components: { Card: { hash: text } },
        text: text && { A: text } },
      __kjsComponents: () => ({ Card: options }),
    }
  }
  const first = linked("first")
  const reloads = []
  const update = connect(first, { createRecord() {}, reload(id, component) { reloads.push(component.setup()) } }, assert.fail)
  const oldDef = first.__kjsComponents().Card
  assert.equal(oldDef.setup(), "first")
  update(linked("second"))
  assert.equal(oldDef.setup(), "second")
  update(linked(null))
  assert.deepEqual(reloads, ["second", "base"])
})
