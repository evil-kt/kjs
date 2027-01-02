// Source offsets are UTF-16, as in Kotlin IR. All edits must be contained
// in the compiler's plain-string ranges. Compare against the last real KLIB
// snapshot, not the previous text update, so a revert clears every override.
import { normalize, sep } from "node:path"

export function ranges(tsv) {
  const files = new Map()
  for (const line of tsv.split(/\r?\n/).filter(Boolean)) {
    const [id, from, to, source] = line.split("\t")
    // IR 使用正斜杠，索引按本机源文件路径与编辑快照对齐。
    const file = normalize(source)
    if (!files.has(file)) files.set(file, [])
    files.get(file).push({ id, start: Number(from), end: Number(to) })
  }
  for (const list of files.values()) list.sort((a, b) => a.start - b.start)
  return files
}

export function updateText(snapshot, current) {
  const values = Object.create(null)
  const lines = []
  for (const [file, before] of snapshot.sources) {
    const after = current.get(file)
    if (after == null) return null
    const offsets = []
    if (before !== after) {
      let pos = 0, delta = 0
      for (const { id, start, end } of snapshot.slots.get(file) ?? []) {
        if (start < pos || end > before.length || start >= end || before[start] !== '"' ||
            before[end - 1] !== '"' || !after.startsWith(before.slice(pos, start + 1), pos + delta)) return null
        const close = after.indexOf('"', start + delta + 1)
        if (close < 0) return null
        const value = after.slice(start + delta + 1, close)
        if (/[\x00-\x1f"\\$]/.test(value)) return null
        if (value !== before.slice(start + 1, end - 1)) values[id] = value
        delta = close + 1 - end
        offsets.push({ end, delta })
        pos = end
      }
      if (after.slice(pos + delta) !== before.slice(pos)) return null
    }
    const shift = i => i + (offsets.findLast(o => o.end <= i)?.delta ?? 0)
    for (const { id, start, end } of snapshot.classes.get(file) ?? []) {
      lines.push([id, shift(start), shift(end), file.split(sep).join("/")].join("\t"))
    }
  }
  return { values, index: lines.join("\n") }
}
