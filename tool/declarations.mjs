import ts from "typescript"
import { signatureDeclaration } from "./infer.mjs"

// KLIB slots and rows are the serialized form of TsType. Only the reachable
// graph of the current public signature contributes to the declaration file.
function renderer(indices, reserved) {
  const rows = new Map(indices.flatMap(index => index.types.map(({ tree }) => [tree[1], tree[3] ?? tree[2]])))
  const seen = new Map(), aliases = []
  const identifier = /^[A-Za-z_$][\w$]*$/
  const title = key => key[0].toUpperCase() + key.slice(1)
  function shape(id, hint) {
    const old = seen.get(id)
    if (old) {
      if (old.body) return old.body
      // Cyclic types need a private declaration. No module-local ID appears
      // in the public signature, even when a cycle crosses a KLIB boundary.
      if (!old.alias) {
        let name = old.hint
        for (let n = 2; reserved.has(name); n++) name = old.hint + n
        reserved.add(name)
        old.alias = name
      }
      return old.alias
    }
    const row = rows.get(id)
    if (!row) throw Error("Missing TypeScript export row for " + hint)
    const item = { hint: title(hint) }
    seen.set(id, item)
    const body = render(row, hint)
    if (body.length > 512 && !item.alias) shape(id, hint)
    if (item.alias) aliases.push("type " + item.alias + " = " + body + ";")
    return item.body = item.alias ?? body
  }
  function fn([, mode, ...types], hint, callable = false, checks = []) {
    const result = types.pop()
    for (const [kind, position, literal] of checks) if (kind === "literal") types[Number(position)] = literal
    const args = types.map((t, i) => {
      const value = render(t, hint + "Arg" + i)
      if (mode === "rest" && i === types.length - 1) return "...arg" + i + ": Array<" + value + ">"
      return "arg" + i + (mode && i >= Number(mode) ? "?" : "") + ": " + value
    })
    return "(" + args.join(", ") + ")" + (callable ? ": " : " => ") + render(result, hint + "Return")
  }
  function record(fields, hint) {
    const parts = []
    for (const [mode, key, child, ...extra] of fields) {
      const name = identifier.test(key) ? key : JSON.stringify(key)
      const nested = hint + (identifier.test(key) ? title(key) : "Field")
      if (mode === "operator") {
        if (key === "invoke") parts.push(fn(child, nested, true, extra))
        else if (key === "get") {
          const writable = fields.some(f => f[0] === "operator" && f[1] === "set")
          parts.push((writable ? "" : "readonly ") + "[key: string]: " + render(child.at(-1), nested))
        } else if (key !== "set") throw Error("Unsupported operator on " + hint)
        continue
      }
      if (mode === "pending" || mode === "remoteMethod") {
        parts.push("readonly " + name + ": unknown")
        continue
      }
      if (!/^(var|val)\??$/.test(mode)) throw Error("Unsupported member " + hint + "." + key)
      const read = render(child, nested)
      if (extra.length && !mode.endsWith("?")) {
        parts.push("get " + name + "(): " + read, "set " + name + "(value: " + render(extra[0], nested + "Input") + ")")
      } else {
        const readonly = mode.startsWith("val") || extra.length
        parts.push((readonly ? "readonly " : "") + name + (mode.endsWith("?") ? "?" : "") + ": " + read)
      }
    }
    return "{ " + parts.join("; ") + " }"
  }
  function render([kind, text, ...parts], hint) {
    const child = t => render(t, hint + "Item")
    switch (kind) {
      case "shape": return shape(text, hint)
      case "record": return record(parts, hint)
      case "nullable": return child(parts[0]) + (text === "both" ? " | null | undefined" : text === "undefined" ? " | undefined" : " | null")
      case "array": case "readonlyArray": return (kind === "array" ? "Array<" : "ReadonlyArray<") + child(parts[0]) + ">"
      case "tuple": case "readonlyTuple": return (kind === "tuple" ? "" : "readonly ") + "[" + parts.map(child).join(", ") + "]"
      case "union": case "intersection": return "(" + parts.map(child).join(kind === "union" ? " | " : " & ") + ")"
      case "function": return "(" + fn([kind, text, ...parts], hint) + ")"
      case "text": return JSON.stringify(text)
      case "bool": if (text === "true" || text === "false") return text; break
      case "numeric": if (text && Number.isFinite(Number(text))) return String(Number(text)); break
      case "int": return "number"
      case "string": case "boolean": case "number": case "void": case "never":
      case "unknown": case "null": case "undefined": case "any": return kind
      case "dynamic": return "any"
      case "opaque": case "callable": return "unknown"
    }
    throw Error("Cannot emit " + kind + " in TypeScript declaration for " + hint)
  }
  return { render, aliases }
}

function edits(text, changes) {
  for (const [start, end, value] of changes.sort((a,b) => b[0] - a[0])) text = text.slice(0,start) + value + text.slice(end)
  return text
}

function parse(text, file = "module.d.mts") {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  if (src.parseDiagnostics.length) throw Error("Invalid " + file + ": " + src.parseDiagnostics[0].messageText)
  return src
}

// Keep the original syntax of a generic rule. A reduced Kotlin view (or
// even a single instantiated TsType) cannot recover const parameters,
// mapped key expressions, default arguments or the spelling of aliases.
function contract(symbol) {
  const { name, inputs, vararg } = symbol.jsExport
  const declaration = parse(signatureDeclaration(symbol.signature)).statements[0]
  if (symbol.plan?.[0] !== "plan") throw Error("Cannot resolve exported @JsSignature for " + symbol.name)
  const parameters = declaration.parameters
  const rest = parameters.findIndex(p => p.dotDotDotToken)
  if (parameters.length !== inputs.length || (rest >= 0 && rest !== vararg) ||
      parameters.some(p => p.name.getText() === "this")) {
    throw Error("@JsSignature parameters do not match the exported Kotlin function " + symbol.name)
  }
  const renamed = ts.factory.updateFunctionDeclaration(declaration, declaration.modifiers, undefined, name,
    declaration.typeParameters, parameters, declaration.type, undefined)
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
  return { text: "export " + printer.printNode(ts.EmitHint.Unspecified, renamed, declaration.getSourceFile()), rest }
}

// Change only the ESM export binding. Kotlin-to-Kotlin calls keep their
// original array ABI. Never edit the compiled function body or evaluate it.
function adaptExports(js, bridges, omitted, pairModule) {
  if (!bridges.size && !omitted.size) return js
  const file = parse(js, "module.mjs")
  const exports = new Map(), clauses = []
  for (const stmt of file.statements) {
    if (!ts.isExportDeclaration(stmt) || stmt.moduleSpecifier || !stmt.exportClause ||
        !ts.isNamedExports(stmt.exportClause)) continue
    clauses.push(stmt.exportClause)
    for (const e of stmt.exportClause.elements) exports.set(e.name.text, e)
  }
  const local = e => (e.propertyName ?? e.name).text
  const changes = [], wrappers = [], replacements = new Map()
  let pair = exports.has("Pair") ? local(exports.get("Pair")) : undefined
  for (const [name, { vararg, pairs }] of bridges) {
    const e = exports.get(name)
    if (!e) throw Error("Cannot find ESM binding for exported rest parameter of " + name)
    let bridge = "__kjs_" + name
    while (js.includes(bridge)) bridge += "_"
    const first = Array.from({length:vararg}, (_, i) => bridge + i)
    const rest = local(e) === "entries" ? "items" : "entries"
    const args = [...first, "..." + rest]
    let array = rest
    if (pairs) {
      if (!pair) {
        // In the per-module dev build Pair is exported by the stdlib ESM.
        const stdlib = file.statements.find(s => ts.isImportDeclaration(s) &&
          s.moduleSpecifier.text === "./kotlin-kotlin-stdlib.mjs")
        if (!stdlib && !pairModule) throw Error("Missing exported Kotlin Pair constructor for " + name)
        pair = "__kjsPair"
        while (js.includes(pair)) pair += "_"
        wrappers.push("import { Pair as " + pair + " } from " +
          (pairModule ? JSON.stringify(pairModule) : stdlib.moduleSpecifier.getText(file)) + ";")
      }
      array += ".map(([a, b]) => new " + pair + "(a, b))"
    }
    wrappers.push("function " + bridge + "(" + args.join(", ") + ") { return " + local(e) + "(" +
      [...first, array].join(", ") + "); }")
    replacements.set(e, bridge + " as " + name)
  }
  for (const clause of clauses) {
    if (!clause.elements.some(e => omitted.has(e.name.text) || replacements.has(e))) continue
    const entries = clause.elements.filter(e => !omitted.has(e.name.text)).map(e => replacements.get(e) ?? e.getText(file))
    changes.push([clause.getStart(file), clause.end, "{ " + entries.join(", ") + " }"])
  }
  if (wrappers.length) {
    const end = file.statements.end
    changes.push([end, end, "\n" + wrappers.join("\n")])
  }
  const result = edits(js, changes)
  if (changes.length) parse(result, "module.mjs")
  return result
}

// Kotlin implicitly exports Pair when it occurs in a vararg. Once all
// such parameters use the tuple bridge it is an implementation detail.
// Keep it when a normal Kotlin signature still exposes a Pair.
function cleanHelpers(source, paired, omitted) {
  const file = parse(source)
  const keep = new Set(file.statements)
  if (paired) {
    const helpers = file.statements.filter(s => s.name?.text === "Pair" &&
      (ts.isClassDeclaration(s) || ts.isModuleDeclaration(s)))
    if (helpers.some(s => ts.isClassDeclaration(s) && s.typeParameters?.length === 2) &&
        !file.statements.some(s => !helpers.includes(s) && /\bPair\s*[<.]/.test(s.getText(file)))) {
      for (const s of helpers) keep.delete(s)
      omitted.add("Pair")
    }
  }
  for (const s of keep) {
    if ((ts.isFunctionDeclaration(s) && s.name?.text === "KtSingleton" ||
         ts.isTypeAliasDeclaration(s) && s.name.text === "Nullable") &&
        !s.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      const usage = new RegExp("\\b" + s.name.text + "\\b")
      if (![...keep].some(other => other !== s && usage.test(other.getText(file)))) keep.delete(s)
    }
  }
  if (!keep.size) return "export {}\n"
  return edits(source,file.statements.filter(s => !keep.has(s)).map(s => [s.pos,s.end,""])).trimStart()
}

export function publicModule(js, types, index, libraries = [], pairModule) {
  const own = new Map()
  const inherited = new Set()
  let paired = false
  for (const lib of libraries) for (const s of lib.symbols) if (s.jsExport) {
    inherited.add(s.jsExport.name)
    paired ||= !!s.jsExport.pairs
  }
  for (const symbol of index?.symbols ?? []) if (symbol.jsExport) {
    const name = symbol.jsExport.name
    if (!ts.isIdentifierText(name, ts.ScriptTarget.Latest)) throw Error("Invalid ESM export name " + name)
    if (own.has(name) || inherited.has(name)) throw Error("Ambiguous jsinfer export " + name + ". Use @JsName to disambiguate it.")
    own.set(name, symbol)
  }
  if (!own.size && !inherited.size) return { js, types }
  const bridges = new Map(), contracts = new Map()
  for (const [name, s] of own) if (s.signature) {
    const rule = contract(s)
    contracts.set(name, rule.text)
    if (rule.rest >= 0) {
      bridges.set(name, s.jsExport)
      paired ||= !!s.jsExport.pairs
    }
  }
  if (types !== undefined) {
    const file = parse(types)
    const { render, aliases } = renderer([...libraries, ...(index ? [index] : [])],
      new Set(file.statements.map(stmt => stmt.name?.text)))
    const changes = []
    // The Kotlin linker also emits the exported functions of dependencies.
    // Those belong to their original npm entry, not this module. In particular
    // several dependencies may export the same name with different row types.
    for (const stmt of file.statements) {
      if (!ts.isFunctionDeclaration(stmt) || !stmt.name || !stmt.type) continue
      const name = stmt.name.text
      if (inherited.has(name)) {
        if (!/\bjsinfer\b/.test(stmt.getText(file))) throw Error("Conflicting JS export " + name + ". Use @JsName to disambiguate it.")
        changes.push([stmt.pos, stmt.end, ""])
        continue
      }
      const s = own.get(name)
      if (!s) continue
      if (contracts.has(name)) {
        changes.push([stmt.getStart(file), stmt.end, contracts.get(name)])
        continue
      }
      const slot = (node, type, hint) => {
        if (type[0] === "missing") return
        if (!node) throw Error("Missing Kotlin type for " + hint)
        changes.push([node.getStart(file), node.end, render(type, hint)])
      }
      s.jsExport.inputs.forEach((t,i) => slot(stmt.parameters[i]?.type, t, name + "Input" + i))
      slot(stmt.type, s.jsExport.output, name + "Result")
    }
    if (changes.length) {
      types = edits(types, changes).trimEnd() + "\n"
      if (aliases.length) types += aliases.join("\n") + "\n"
      types = cleanHelpers(types, paired, inherited)
    }
  }
  return { js: adaptExports(js, bridges, inherited, pairModule), types }
}
