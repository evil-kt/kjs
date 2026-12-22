// Native Kotlin symbols, member signatures and @JsSignature already live in
// linkdata. The resource adds the TS facts lost by projection to Kotlin types.
// Never resolve producer paths or evaluate producer JS when reading it.
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { unzipSync, zipSync } from "fflate"
import { inspectLibrary, libraryProjection, projectionEntry, projectionLimit } from "../lib/packages.js"
import { node, version } from "./type-ir.mjs"

// v2 resolves keys from binary @JsView type annotations. Accept v1 class
// references when reading an older dependency, never emit them for new rows.
const format = 2
const hash = bytes => createHash("sha256").update(bytes).digest("hex")
const digest = value => hash(JSON.stringify(value))
const identified = value => ({ ...value, digest: digest(value) })
const shape = /^(?:row|lazy|Shape|Deferred)_[a-f0-9]{24}$/

// The type IR is data, not a serialized TS Program. Bound both depth and size
// before passing any dependency-supplied tree to the compiler or the editor.
function visit(t, action, depth = 0) {
  if (depth > 96 || !Array.isArray(t) || typeof t[0] !== "string" || !/^[A-Za-z][A-Za-z0-9?]*$/.test(t[0]) ||
      typeof t[1] !== "string" || t.length > 65536) throw Error("invalid projection IR")
  action(t)
  for (let i = 2; i < t.length; i++) visit(t[i], action, depth + 1)
}

// A TS definition ID normally includes a file name and line number. Use the
// rule's own declaration table as a namespace, including for standard-library
// aliases such as Pick and Readonly. Never rewrite literal TS string types.
function relocate(plan, id) {
  const definitions = new Map(plan[2].slice(2).map((definition, i) => [definition[1], id + "/type/" + i]))
  let branded = false
  visit(plan, t => {
    switch (t[0]) {
      case "signature": t[1] = id; break
      case "definition":
      case "ref": {
        const key = definitions.get(t[1])
        if (!key) throw Error("Unbound TS definition in " + id)
        t[1] = key
        break
      }
      case "brand":
      case "optionalBrand":
      case "privateBrand":
        branded = true
    }
  })
  // Keep the original Kotlin declaration usable. Never send a nominal
  // producer identity to another Program as a structural substitute.
  return branded ? node("invalid", "KLIB rule requires the original TS brand for " + id) : plan
}

function verify(data, module) {
  if (![1,format].includes(data.format) || data.irVersion !== version || data.module !== module) {
    throw Error(`expected projection format ${format}, ${version}, module ${module}`)
  }
  if (![data.types, data.symbols, data.references].every(Array.isArray)) throw Error("invalid projection index")
  const ids = new Set(), used = new Set(), symbols = new Set()
  for (const { digest: expected, ...item } of [...data.types, ...data.symbols]) {
    if (digest(item) !== expected) throw Error("stale projection " + item.id)
  }
  for (const { id, tree } of data.types) {
    if (!shape.test(id) || ids.has(id) || tree?.[0] !== "projection" || tree[1] !== id || !["record", "opaque"].includes(tree[2]?.[0])) {
      throw Error("invalid projection " + id)
    }
    ids.add(id)
    visit(tree, ([kind, key, detail]) => {
      if (kind === "shape") used.add(key)
      if (kind === "deferred" || kind === "pending" && detail?.[0] !== "hint" ||
          kind === "remoteMethod" && detail?.[0] !== "arity") throw Error("nonportable member " + id + "." + key)
    })
  }
  for (const ref of data.references) {
    if (!shape.test(ref.id) || ids.has(ref.id) || !ref.module || !ref.digest) throw Error("invalid reference " + ref.id)
    ids.add(ref.id)
  }
  for (const symbol of data.symbols) {
    if (!symbol.name || !symbol.id || symbols.has(symbol.id) || !Array.isArray(symbol.types)) throw Error("invalid symbol " + symbol.name)
    symbols.add(symbol.id)
    for (const key of symbol.types) if (!ids.has(key)) throw Error("missing " + key + " for " + symbol.name)
    if (symbol.jsExport) {
      const { name, inputs, output, vararg, pairs } = symbol.jsExport
      if (symbol.kind !== "function" || typeof name !== "string" || !name || !Array.isArray(inputs) ||
          (vararg !== undefined && (!Number.isSafeInteger(vararg) || vararg < 0 || vararg >= inputs.length)) ||
          (pairs !== undefined && (pairs !== true || vararg === undefined))) throw Error("invalid JS export " + symbol.name)
      for (const slot of [...inputs, output]) visit(slot, ([kind, key]) => {
        if (kind === "shape" && !symbol.types.includes(key)) throw Error("unbound JS export type in " + symbol.name)
      })
    }
    if (symbol.plan) {
      if (symbol.plan[0] === "invalid" && typeof symbol.signature === "string" && typeof symbol.plan[1] === "string") continue
      if (typeof symbol.signature !== "string" || symbol.plan[0] !== "plan" || symbol.plan[1] !== version ||
          symbol.plan[2]?.[0] !== "definitions" || symbol.plan[3]?.[1] !== "__signature") {
        throw Error("invalid call rule for " + symbol.name)
      }
      const defs = new Set(symbol.plan[2].slice(2).map(t => t[1]))
      visit(symbol.plan, ([kind, value]) => {
        if (kind === "ref" && !defs.has(value)) throw Error("missing TS definition for " + symbol.name)
      })
    }
  }
  for (const id of used) if (!ids.has(id)) throw Error("missing nested projection " + id)
  return data
}

function owners(indices) {
  const table = new Map()
  for (const { module, types } of indices) for (const { id, digest } of types) {
    const previous = table.get(id)
    if (previous) throw Error(`Conflicting projection ${id} in ${module} and ${previous.module}`)
    table.set(id, { module, id, digest })
  }
  return table
}

export function projectionLibraries(paths) {
  const result = []
  for (const path of paths) {
    const text = libraryProjection(path)
    if (!text) continue
    try { result.push(verify(JSON.parse(text), inspectLibrary(path).module)) }
    catch (error) { throw Error(`Invalid kjs KLIB ${path}: ${error.message}`, { cause: error }) }
  }
  const table = owners(result)
  for (const { module, references } of result) for (const ref of references) {
    const found = table.get(ref.id)
    if (found?.module !== ref.module || found.digest !== ref.digest) {
      throw Error(`Missing or stale projection ${ref.module}.${ref.id} required by ${module}`)
    }
  }
  return result
}

export function snapshotLibrary({ module, symbols, types }) {
  const rules = symbols.filter(s => s.plan).map(s => node("rule", s.name, node("contract", s.signature), s.plan))
  return node("library", module, ...types.map(t => t.tree), ...rules)
}

// Write only into a staged KLIB. The manifest binds the resource to the
// archive, and npm integrity (when present) covers the final bytes.
export function embedProjections(klib, draft, module, libraries) {
  const raw = JSON.parse(readFileSync(draft, "utf8"))
  const table = owners(libraries)
  const data = verify({ format, irVersion: raw.irVersion, module,
    symbols: raw.symbols.map(s => {
      const id = module + "/" + s.kind + "/" + s.name + "#" + digest(s.parameters).slice(0, 24)
      if (s.plan) s.plan = relocate(s.plan, id)
      return identified({ id, ...s })
    }),
    types: raw.types.map(tree => identified({ id: tree[1], tree })),
    references: raw.references.map(id => {
      const ref = table.get(id)
      if (!ref) throw Error("Unknown imported projection " + id + " in " + module)
      return ref
    })
  }, module)
  const bytes = Buffer.from(JSON.stringify(data))
  if (bytes.length > projectionLimit) throw Error("Oversized kjs projection index in " + module)
  const entries = unzipSync(readFileSync(klib))
  const manifest = Buffer.from(entries["default/manifest"]).toString().trimEnd()
  if (!manifest.split(/\r?\n/).includes("unique_name=" + module)) throw Error("Wrong KLIB owner for " + module)
  entries["default/manifest"] = Buffer.from(manifest + "\nkjs_projection_sha256=" + hash(bytes) + "\n")
  entries[projectionEntry] = bytes
  writeFileSync(klib, zipSync(entries, { mtime: new Date(2000, 0, 1) }))
  return data
}
