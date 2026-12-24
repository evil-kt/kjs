import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { extract } from "tar"
import { developmentSession } from "../tool/index.mjs"
import { splitStdlib } from "../tool/stdlib.mjs"
import { stageShelf } from "./shelf-project.mjs"

// Isolated real compiler benchmark. There is no browser in this measurement.
const repo = resolve(import.meta.dirname, "..")
const sample = join(repo, "examples/kvue-vite")
const count = Number(process.argv[2] ?? 6)
assert.ok(Number.isSafeInteger(count) && count > 0)
mkdirSync(join(repo, ".kjs"), { recursive: true })
const root = mkdtempSync(join(repo, ".kjs/bench-"))
const shared = process.argv.includes("--shared")
if (shared) {
  stageShelf(root,true)
  const runtime = "@evil-kt/stdlib"
  const pkg = JSON.parse(readFileSync(join(root,"package.json"),"utf8"))
  const dir = join(root,"node_modules",runtime)
  mkdirSync(dir,{recursive:true})
  await extract({file:join(root,pkg.dependencies[runtime].slice("file:".length)),cwd:dir,strip:1})
} else for (const file of ["package.json", "kotlin.json", "tsconfig.json", "src"]) {
  cpSync(join(sample, file), join(root, file), { recursive: true })
}
const verifyFir = process.env.KJS_VERIFY_FIR === "1"
if (verifyFir) cpSync(join(repo, "examples/klib/records/src/Records.kt"), join(root, "src/Records.kt"))
const session = developmentSession(root)
const file = join(root, "src/ShelfHeader.kt")
const source = readFileSync(file, "utf8")
const literal = '"私人阅读空间"'
const read = file => readFileSync(file, "utf8")
const revision = js => JSON.parse(js.trim().split("export const __kjsRevision = ").at(-1).slice(0, -1))
const median = arr => {
  const a = [...arr].sort((a, b) => a - b)
  return (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2
}
try {
  const initial = await session.build({})
  assert.equal(initial.stats.mode, "cold")
  const resident = process.env.KJS_RESIDENT_IR !== "0"
  const fir = process.env.KJS_RESIDENT_FIR !== "0"
  const memory = resident && fir && (verifyFir || process.env.KJS_VERIFY_IR !== "1")
  assert.equal(initial.stats.fir, fir ? "prime" : "standard")
  if (fir) assert.ok(initial.stats.libraries > 0 && initial.stats.sources >= 7)
  assert.equal(initial.stats.backend, resident ? "prime" : "standard")
  if (resident) assert.ok(initial.stats.modules > 1 && initial.stats.symbols > 0)
  const base = read(initial.js)
  assert.doesNotMatch(read(initial.types), /__kjs/)
  if (shared) {
    assert.equal(read(join(root,".kjs/dev",splitStdlib)), 'export * from "@evil-kt/stdlib";\n')
    if (verifyFir) assert.match(read(initial.types),/import type \{ Pair \} from "@evil-kt\/stdlib"/)
  }
  const components = revision(base).components
  assert.equal(Object.keys(components).length, 6)
  async function edit(replacement, mode) {
    const t = performance.now()
    writeFileSync(file, source.replace(literal, replacement))
    const result = await session.build({})
    const elapsed = Math.round(performance.now() - t)
    if (shared) assert.deepEqual(result.changedModules,[])
    assert.equal(result.stats.mode, mode)
    const next = read(result.js)
    const rev = revision(next)
    assert.equal(rev.shared, revision(base).shared)
    assert.deepEqual(Object.keys(components).filter(k => rev.components[k].hash !== components[k].hash), ["shelf.ShelfHeader"])
    if (mode === "text") {
      assert.deepEqual(Object.values(rev.text), [JSON.parse(replacement)])
      assert.equal(next.split("export const __kjsRevision")[0], base.split("export const __kjsRevision")[0])
    } else {
      assert.deepEqual(result.stats.files, ["ShelfHeader.kt"])
      assert.equal(result.stats.fir, memory ? "resident" : fir ? "archive" : "standard")
      if (fir) assert.equal(result.stats.phases.length, 4)
      assert.equal(result.stats.backend, resident ? "resident" : "standard")
      assert.equal(rev.text, undefined)
      assert.ok(next.includes(replacement.split('"')[1]))
    }
    return elapsed
  }
  const text = [], code = []
  for (let n = 0; n < count; n++) text.push(await edit(JSON.stringify("读书 📚 " + n), "text"))
  for (let n = 0; n < count; n++) code.push(await edit(`"iteration-${n}".uppercase()`, "incremental"))
  const good = read(initial.js)
  writeFileSync(file, source.replace(literal, "missingSymbol()"))
  await assert.rejects(session.build({}), /missingSymbol/)
  assert.equal(read(initial.js), good)
  await edit('"recovered".uppercase()', "incremental")
  if (verifyFir || process.env.KJS_VERIFY_IR === "1") {
    const cover = join(root, "src/BookCover.kt")
    const original = read(cover)
    const old = 'subtitle.split(" ").joinToString(" ") { capitalize(it) }'
    for (const expr of ["subtitle.uppercase()", "subtitle.lowercase()",
      "if (title.length > 2) subtitle.uppercase() else title", 'subtitle + " · " + title.length',
      'subtitle.lowercase() + " / " + (title.length + 1)', 'title + " · " + subtitle.uppercase()', old]) {
      writeFileSync(cover, original.replace(old, expr))
      const result = await session.build({})
      assert.deepEqual(result.stats.files, ["BookCover.kt"])
      assert.equal(result.stats.fir, memory ? "resident" : fir ? "archive" : "standard")
      assert.equal(result.stats.backend, resident ? "resident" : "standard")
      assert.ok(read(result.js).includes("recovered"))
    }
    writeFileSync(file, source)
    await session.build({})
    assert.equal(read(initial.js).split("export const __kjsRevision")[0], base.split("export const __kjsRevision")[0])
    // Keep a third file's edit exclusively in memory across an archive rebase.
    // Neither of the next two writes touches this file again.
    if (verifyFir && memory) {
      const filters = join(root, "src/ShelfFilters.kt")
      writeFileSync(filters, read(filters).replace("text(tab)", 'text(tab + "pending-marker")'))
      const pending = await session.build({})
      assert.equal(pending.stats.fir, "resident")
      assert.ok(read(pending.js).includes("pending-marker"))
    }
    writeFileSync(file, source.replace(literal, '"both-edited".uppercase()'))
    writeFileSync(cover, original.replace(old, "subtitle.uppercase()"))
    const both = await session.build({})
    if (fir) assert.equal(both.stats.fir, "archive")
    assert.equal(both.stats.backend, resident ? "rebase" : "standard")
    const rebuilt = ["BookCover.kt", "ShelfHeader.kt"]
    if (verifyFir && memory) rebuilt.push("ShelfFilters.kt")
    assert.deepEqual(both.stats.files.sort(), rebuilt.sort())
    if (verifyFir && memory) assert.ok(read(both.js).includes("pending-marker"))
    writeFileSync(cover, original)
    const after = await session.build({})
    assert.ok(read(after.js).includes("both-edited"))
    assert.deepEqual(after.stats.files, ["BookCover.kt"])
    if (verifyFir) {
      const card = join(root, "src/BookCard.kt")
      const cardSource = read(card)
      // Source-FIR lookup crosses a TS projection, a Kotlin internal symbol
      // in another file (filters), and generated Kotlin component factories.
      writeFileSync(card, cardSource.replace("h2(book.title)", "h2(book.unknownField)"))
      const beforeError = read(initial.js)
      await assert.rejects(session.build({}), /unknownField/)
      assert.equal(read(initial.js), beforeError)
      writeFileSync(card, cardSource.replace("h2(book.title)", "h2(book.title.uppercase())"))
      const repaired = await session.build({})
      assert.deepEqual(repaired.stats.files, ["BookCard.kt"])
      assert.ok(read(repaired.js).includes("both-edited"))
      if (memory) assert.ok(read(repaired.js).includes("pending-marker"))
      // Changing the keys keeps the classifier and the call site identical.
      // A stale FIR scope would still resolve the first field on the new row.
      const field = (key, member) => source.replace(literal,
        `example.records.record("${key}" to "live-${key}").${member}`)
      writeFileSync(file, field("first", "first"))
      const first = read((await session.build({})).js)
      assert.match(first, /live-first/)
      writeFileSync(file, field("second", "first"))
      await assert.rejects(session.build({}), /unresolved reference 'first'/i)
      assert.equal(read(initial.js), first)
      writeFileSync(file, field("second", "second"))
      const fixed = await session.build({})
      assert.deepEqual(fixed.stats.files, ["ShelfHeader.kt"])
      if (memory) assert.equal(fixed.stats.fir, "resident")
      const output = read(fixed.js)
      assert.match(output, /live-second/)
      assert.doesNotMatch(output, /IrLinkageError|(?:Shape|Deferred)_[a-f0-9]{24}/)
      console.log("Independent FIR and K2JS pipelines verified the source changes")
    }
    console.log("K2JS reference matched the app JS and declarations after each edit and revert")
  }
  console.table({ text: { medianMs: median(text), samples: text.join(" ") },
    incremental: { medianMs: median(code), samples: code.join(" ") } })
} finally {
  await session.close()
  rmSync(root, { force: true, recursive: true })
}
