import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"

function digest(input) {
  return createHash("sha256").update(input).digest("hex").slice(0, 24)
}

// Only inspect KSP's generated public API. Do not depend on JS name mangling,
// initialization order, or the source file being named after its component.
export function componentBridge(generated, work, adapter, incremental = false, perFile = false) {
  const entries = []
  for (const path of generated) {
    const text = readFileSync(path, "utf8")
    // Generic components share one definition, exposed as Definition<out C<*, ...>>.
    // Keep concrete specializations out of the registry.
    const def = text.match(/public\s+object\s+(\w+)\s*\{\s*public\s+val\s+(\w+):\s*(\w+)<\s*(?:out\s+)?(\w+)(?:\s*<\s*\*(?:\s*,\s*\*)*\s*>)?\s*>/)
    if (!def || def[2] !== adapter.definitionProperty || def[3] !== adapter.definitionType) continue
    const pkg = text.match(/^package\s+([^\r\n]+)$/m)?.[1]?.trim()
    const prefix = pkg ? pkg + "." : ""
    entries.push({
      name: prefix.replaceAll("`", "") + def[4],
      reference: prefix + def[1] + "." + def[2] + "." + adapter.value,
      factory: path,
      contract: digest(text),
    })
  }
  entries.sort((a, b) => a.name.localeCompare(b.name))
  if (!entries.length) return { entries }
  const source = join(work, "KjsHmr.kt")
  // A component importing the registry for every literal would create a
  // cycle through all six KSP factories. File-local edits already patch the
  // fallback argument, so the lookup has no mutable module-wide state.
  const literals = incremental && perFile ? join(work,"KjsText.kt") : undefined
  if (literals) writeFileSync(literals,
    "package dev.kjs.hmr\nfun kjsText(id: String, original: String): String = original\n")
  writeFileSync(source, [
    "@file:OptIn(kotlin.js.ExperimentalJsExport::class)",
    "package dev.kjs.hmr",
    ...(incremental && !perFile ? [
      "private var textOverrides: dynamic = null",
      "@JsExport",
      "fun __kjsSetText(values: dynamic) { textOverrides = values }",
      "fun kjsText(id: String, original: String): String = if (textOverrides == null) original else textOverrides[id] ?: original",
    ] : []),
    "@JsExport",
    "fun __kjsComponents(): dynamic {",
    '    val components = js("Object.create(null)")',
    ...entries.map(e => `    components[${JSON.stringify(e.name)}] = ${e.reference}`),
    "    return components",
    "}", "",
  ].join("\n"))
  return { entries, source, literals }
}

// Version each component independently. Changes outside these class ranges,
// including helpers in the same file, belong to the shared module.
export function componentRevision(project, entries, kotlin, indexText, sharedKey) {
  const files = new Map(kotlin.map(file => [file, []]))
  const contracts = new Map(entries.map(e => [e.name, e.contract]))
  if (!entries.length || contracts.size !== entries.length) return null
  for (const line of indexText.split("\n").filter(Boolean)) {
    const [name, start, end, file] = line.split("\t")
    if (!file || !contracts.has(name)) return null
    const path = resolve(project.root, file)
    if (!files.has(path)) return null
    files.get(path).push({ name, start: Number(start), end: Number(end) })
  }
  const components = Object.create(null)
  const shared = [sharedKey]
  for (const [file, ranges] of files) {
    const src = readFileSync(file, "utf8").replace(/\r\n?/g, "\n")
    const relativeFile = relative(project.root, file).split(sep).join("/")
    let last = 0
    shared.push(relativeFile)
    for (const { name, start, end } of ranges.sort((a, b) => a.start - b.start)) {
      if (!(last <= start && start < end && end <= src.length) || components[name]) return null
      shared.push(src.slice(last, start), name, contracts.get(name))
      components[name] = { file: relativeFile, hash: digest(src.slice(start, end)) }
      last = end
    }
    shared.push(src.slice(last))
  }
  if (Object.keys(components).length !== entries.length) return null
  return {
    scope: digest(project.root + "\0" + (project.name ?? project.module) + "\0" + project.module),
    shared: digest(JSON.stringify(shared)), components,
  }
}
