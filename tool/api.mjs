import { readFileSync } from "node:fs"
import { join, basename, dirname } from "node:path"
import ts from "typescript"
import { checkDiagnostics, packageName } from "../lib/bindings.js"
import { typeContext, valueBinding } from "./typescript.mjs"

const defaultOptions = {
  strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  types: [], lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  declaration: true, noEmitOnError: true,
}

// Preserve the number of parameters of an unambiguous callback. FIR substitutes
// only its input types. Each return variable stays free for K2 to infer.
function signature(checker, fn, file) {
  const signatures = checker.getTypeOfSymbolAtLocation(fn, file).getCallSignatures()
  if (!signatures.length) throw new Error("Expected a callable export: " + fn.name)
  if (fn.name === "default" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(fn.name)) {
    throw new Error("Expected a named function export, found " + fn.name)
  }
  const required = signatures.map(sig => {
    const params = sig.getDeclaration().parameters
    if (params.some(p => p.name.getText() === "this")) {
      throw new Error("Unsupported this parameter on " + fn.name)
    }
    return params.reduce((n, p, i) => p.questionToken || p.initializer || p.dotDotDotToken ? n : i + 1, 0)
  })
  const min = Math.min(...required)
  const variadic = signatures.some(sig => sig.getDeclaration().parameters.at(-1)?.dotDotDotToken)
  const max = variadic ? min : Math.max(...signatures.map(sig => sig.getParameters().length))
  const vars = []
  let trailing = false
  const params = Array.from({ length: max }, (_, i) => {
    let type = "dynamic"
    const callbacks = signatures.map(sig => {
      const arg = sig.getParameters()[i]
      if (!arg) return
      const value = checker.getNonNullableType(checker.getTypeOfSymbol(arg))
      // Callable objects have a distinct Kotlin interface. Requiring a
      // Kotlin FunctionN here would reject them before FIR sees the call.
      const calls = value.getCallSignatures()
      return calls.length && value.getProperties().length ? [] : calls
    })
    if (i < min && callbacks.every(s => s?.length === 1)) {
      const arities = callbacks.map(s => s[0].getParameters().length)
      if (new Set(arities).size === 1) {
        const result = "R" + i
        vars.push(result)
        type = "(" + Array(arities[0]).fill("dynamic").join(", ") + ") -> " + result
      }
    }
    // An overload can accept either a function or an options object. Keep
    // a free variable for its result if FIR selects the lambda form.
    const unionCallback = () => signatures.some(sig => {
      const p = sig.getParameters()[i]
      const arg = p && checker.getNonNullableType(checker.getTypeOfSymbol(p))
      return arg?.isUnion() && arg.types.some(t => t.getCallSignatures().length)
    })
    if (i < min && type === "dynamic" && (callbacks.some(s => s?.length) || unionCallback())) {
      type = "P" + i
      vars.push(type)
    }
    if (i === min - 1 && min < max) {
      const open = signatures.some(sig => {
        const p = sig.getParameters()[i]
        return p && (checker.getTypeOfSymbol(p).flags & (ts.TypeFlags.TypeParameter | ts.TypeFlags.Any))
      })
      trailing = type !== "dynamic" || open
    }
    return `p${i}: ${type}${i >= min ? " = definedExternally" : ""}`
  })
  if (variadic) params.push("vararg args: dynamic")
  const generics = vars.length ? "<" + vars.join(", ") + "> " : ""
  const declare = inputs => `external fun ${generics}${packageName(fn.name)}(${inputs.join(", ")}): dynamic`
  // Kotlin trailing lambdas bind to the final parameter. Offer the shorter
  // declaration when the required callback precedes optional options.
  return trailing ? declare(params.slice(0, min)) + "\n" + declare(params) : declare(params)
}

function namespace(alias, entry) {
  if (!/^[A-Za-z][A-Za-z_0-9]*$/.test(alias) ||
      !/^(?:node:|@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(entry.package) ||
      (entry.exports !== undefined && (!Array.isArray(entry.exports) || !entry.exports.length))) throw new Error("Invalid npm import: " + alias)
  return `export * as ${alias} from ${JSON.stringify(entry.package)}`
}

function render(module, pkg, label, functions) {
  return [
    "// Generated from " + label + " by kjs.",
    `@file:JsModule(${JSON.stringify(module)})`, "package " + pkg, "", ...functions, "",
  ].join("\n")
}

export function projectApi(p) {
  const tsContext = typeContext(p)
  if (!p.api && !Object.keys(p.npm).length && !p.globals.length) {
    return { base: p.src, kotlin: "", header: "", npm: new Map(), inputs: [...tsContext.inputs, ...tsContext.roots],
      context: tsContext, empty: true }
  }
  return generate(p.api ?? join(p.root, "__empty.ts"), p.npm, { vite: true, empty: !p.api,
    context: tsContext, globals: p.globals, suffix: p.multi ? "/" + p.name : "", sidecar: p.sidecar })
}

export function generate(source, packages = {}, { vite = false, empty = false, context, globals = [], suffix = "", sidecar } = {}) {
  if (!ts.version.startsWith("6.")) throw new Error("Expected TypeScript 6")
  const base = dirname(source)
  const options = { ...(context?.options ?? defaultOptions) }
  // TS checks output collisions even when emit() only writes to a callback.
  // Use the same root as the project's final TS check. Keep declaration-only
  // cycle isolation independent of any virtual JS output paths.
  if (options.allowJs) {
    options.outDir = join(base, ".kjs-virtual-output")
    if (context?.root) options.rootDir = context.root
  }
  const moduleId = sidecar ? "./" + sidecar : vite ? "virtual:kjs-api" + suffix : "./db.mjs"
  const imports = Object.entries(packages).map(([alias, entry]) => namespace(alias, entry)).join("\n")
  const index = join(base, "__kjs_imports.ts")
  const host = ts.createCompilerHost(options)
  const load = host.getSourceFile
  const input = empty ? "export {}" : readFileSync(source, "utf8")
  // If this entry imports Kotlin, only use its isolated declaration for the
  // first pass. A normal, fully checked TS program follows Kotlin linking.
  const cycle = vite && ts.preProcessFile(input).importedFiles.some(f => /^virtual:kotlin(\/|$)/.test(f.fileName))
  let header, js
  if (cycle) {
    const result = ts.transpileDeclaration(input, { fileName: source,
      compilerOptions: { ...(context?.options ?? defaultOptions), allowJs: false, checkJs: false }, reportDiagnostics: true })
    checkDiagnostics("Cannot isolate TS exports in the Kotlin cycle", result.diagnostics ?? [])
    header = result.outputText
    source = join(base, "__kjs_exports.d.ts")
  }
  host.getSourceFile = (path, ...args) => {
    if (path === index) return ts.createSourceFile(index, imports, ts.ScriptTarget.ES2022, true)
    if (path === source && (empty || cycle)) return ts.createSourceFile(source, header ?? input, ts.ScriptTarget.ES2022, true)
    return load(path, ...args)
  }
  const program = ts.createProgram([source, index, ...(context?.roots ?? [])], options, host)
  checkDiagnostics("Invalid TS API", ts.getPreEmitDiagnostics(program))
  const checker = program.getTypeChecker()
  const file = program.getSourceFile(source)
  const exports = checker.getExportsOfModule(checker.getSymbolAtLocation(file))
  function line(s, prefix, auto = false) {
    if (!/^[A-Za-z_]\w*$/.test(s.name) || s.name === "default" || !(s.flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Alias))) return
    if (checker.getTypeOfSymbolAtLocation(s, file).getCallSignatures().length) {
      try { return signature(checker, s, file) }
      catch (error) { if (!auto) throw error }
    }
    return valueBinding(checker, s, s.name, prefix)
  }
  const kotlin = render(moduleId, "dev.kjs.tables", basename(source),
    exports.map(fn => line(fn, "local")).filter(Boolean))
  const ambient = globals.length ? ["package dev.kjs.globals", ...globals.map(name => {
    if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error("Invalid global name " + name)
    const symbol = checker.resolveName(name, file, ts.SymbolFlags.Value, false)
    if (!symbol) throw new Error("Unknown platform global " + name)
    return valueBinding(checker, symbol, name, "global")
  })].join("\n\n") : ""
  const npm = new Map()
  for (const statement of program.getSourceFile(index).statements) {
    const alias = statement.exportClause.name.text
    const entry = packages[alias]
    const mod = checker.getSymbolAtLocation(statement.moduleSpecifier)
    const members = checker.getExportsOfModule(mod)
    const lines = (entry.exports ?? members.map(m => m.name)).map(name => {
      const symbol = members.find(s => s.name === name)
      if (!symbol) throw new Error(`No named export ${entry.package}.${name}`)
      return line(symbol, alias, !entry.exports)
    }).filter(Boolean)
    npm.set(alias, render(entry.package, "dev.kjs.npm." + packageName(alias), entry.package, lines))
  }
  if (!cycle) {
    const emitted = program.emit(file, (path, contents) => {
      if (/\.m?js$/.test(path)) js = contents
      if (/\.d\.m?ts$/.test(path)) header = contents
    })
    checkDiagnostics("TS emit failed", emitted.diagnostics)
  }
  if (!header) throw new Error("Missing declaration file for " + source)
  // A dependency can change a result type without changing the entry's text.
  const inputs = program.getSourceFiles().filter(f => !program.isSourceFileDefaultLibrary(f) &&
    f.fileName !== source && f.fileName !== index).map(f => f.fileName)
  return { kotlin, ambient, js: vite ? undefined : js, declaration: header, header: header + "\n" + imports,
    npm, base, cycle, context: context ?? { npm: packages, options: defaultOptions },
    inputs: [...inputs, ...(context?.inputs ?? [])] }
}
