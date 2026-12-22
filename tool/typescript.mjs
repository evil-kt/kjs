import { existsSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import ts from "typescript"
import { checkDiagnostics } from "../lib/bindings.js"

export function typeContext(p) {
  if (p.ts) return p.ts
  const defaults = { strict: true, allowJs: true, checkJs: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [],
    lib: p.platform.lib.map(item => item.startsWith("lib.") ? item : "lib." + item.toLowerCase() + ".d.ts"),
    skipLibCheck: true }
  const inputs = new Set()
  let options = defaults, scripts = []
  if (p.tsconfig) {
    const parsed = ts.getParsedCommandLineOfConfigFile(p.tsconfig, {}, {
      ...ts.sys, readFile(file) {
        if (file.endsWith(".json")) inputs.add(file)
        return ts.sys.readFile(file)
      },
      onUnRecoverableConfigFileDiagnostic: d => checkDiagnostics(p.tsconfig, [d]),
    })
    checkDiagnostics(p.tsconfig, parsed.errors.filter(e => e.code !== 18003))
    scripts = parsed.fileNames
    options = { ...defaults, ...parsed.options }
  }
  // Resolve ambient types relative to the app first, then use the tool's bundled
  // Node / Bun declarations. Never rely on all visible @types being auto-included.
  const roots = new Set(scripts.filter(f => /\.d\.[cm]?ts$/.test(f)))
  for (const name of new Set([...p.platform.types, ...(p.config.typescript?.types ?? []), ...options.types ?? []])) {
    if (isAbsolute(name)) {
      if (!existsSync(name)) throw new Error("Missing declaration " + name)
      roots.add(name)
      continue
    }
    const resolveType = dir => ts.resolveTypeReferenceDirective(name, join(dir, "__kjs.ts"), options, ts.sys).resolvedTypeReferenceDirective
    const type = resolveType(p.root) ?? resolveType(import.meta.dirname)
    if (!type) throw new Error(`Cannot resolve TypeScript type '${name}' in ${p.name}`)
    roots.add(type.resolvedFileName)
  }
  options = { ...options, types: [], declaration: true, noEmit: false, noEmitOnError: true,
    composite: false, incremental: false, emitDeclarationOnly: false }
  for (const key of ["configFile", "tsBuildInfoFile", "outDir", "declarationDir", "rootDir", "outFile"]) delete options[key]
  return p.ts = { options, roots: [...roots], scripts, inputs: [...inputs],
    environment: p.name, root: p.root, npm: p.npm, fallback: p.fallback }
}

// Ambient values and exported objects need an actual Kotlin declaration in
// addition to the TS call service. Bound recursion for large host APIs.
export function valueBinding(checker, symbol, name, prefix) {
  const defs = []
  const seen = new Map()
  function type(t, label, depth) {
    if (t.flags & ts.TypeFlags.StringLike) return "String"
    if (t.flags & ts.TypeFlags.NumberLike) return "Double"
    if (t.flags & ts.TypeFlags.Boolean) return "Boolean"
    if (t.flags & ts.TypeFlags.Void) return "Unit"
    if (t.isUnion()) {
      const base = checker.getNonNullableType(t)
      if (base !== t) {
        const value = type(base, label, depth)
        return value === "dynamic" ? value : value + "?"
      }
    }
    if (seen.has(t)) return seen.get(t)
    if (!depth || !(t.flags & ts.TypeFlags.Object) || t.getCallSignatures().length || seen.size > 24) return "dynamic"
    if (checker.isArrayType(t)) return "Array<" + type(checker.getTypeArguments(t)[0], label + "_item", depth - 1) + ">"
    const props = checker.getPropertiesOfType(t).filter(s => /^[a-zA-Z_]\w*$/.test(s.name))
    if (!props.length) return "dynamic"
    seen.set(t, label)
    const fields = props.map(prop => {
      const value = checker.getTypeOfSymbol(prop)
      if (value.getCallSignatures().length) return "  fun `" + prop.name + "`(vararg args: dynamic): dynamic"
      return "  val `" + prop.name + "`: " + type(value, label + "_" + prop.name, depth - 1)
    })
    defs.push("external interface " + label + " {\n" + fields.join("\n") + "\n}")
    return label
  }
  const value = checker.getTypeOfSymbol(symbol)
  if (value.getCallSignatures().length) return "external fun `" + name + "`(vararg args: dynamic): dynamic"
  const result = type(value, "Kjs_" + prefix + "_" + name, 2)
  return [...defs, "external val `" + name + "`: " + result].join("\n")
}
