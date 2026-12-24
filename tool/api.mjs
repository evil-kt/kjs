import { readFileSync } from "node:fs"
import { join, basename, dirname, relative, sep } from "node:path"
import ts from "typescript"
import { checkDiagnostics, packageName } from "../lib/bindings.js"
import { typeContext, valueBinding } from "./typescript.mjs"
import { importSources } from "./project.mjs"
import { importError, runtimeExport } from "./imports.mjs"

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

export function projectApi(p, previous, { idea = false } = {}) {
  if (!p.imports) importSources(p,{allowEmpty:true})
  const modules = p.imports.entries
  const tsContext = typeContext(p)
  if (!p.api && !Object.keys(p.npm).length && !p.globals.length && !modules.length) {
    return { base: p.src, kotlin: "", header: "", npm: new Map(), inputs: [...tsContext.inputs, ...tsContext.roots],
      context: tsContext, empty: true }
  }
  return generate(p.api ?? join(p.root, "__empty.ts"), p.npm, { vite: true, empty: !p.api,
    context: tsContext, globals: p.globals, suffix: p.multi ? "/" + p.name : "", sidecar: p.sidecar, previous, modules, idea })
}

function localSpecifier(base, path) {
  const specifier = relative(base,path).split(sep).join("/").replace(/\.ts$/, ".js").replace(/\.mts$/, ".mjs")
  return specifier.startsWith("../") ? specifier : "./" + specifier
}

function isolated(path, input, options) {
  if (!ts.preProcessFile(input).importedFiles.some(f => /^virtual:kotlin(\/|$)|\.kt$/.test(f.fileName))) return
  const result = ts.transpileDeclaration(input, {fileName:path,
    compilerOptions:{...options, allowJs:false, checkJs:false},reportDiagnostics:true})
  checkDiagnostics("Cannot isolate TS exports in the Kotlin cycle: "+path,result.diagnostics ?? [])
  return result.outputText
}

export function generate(source, packages = {}, { vite = false, empty = false, context, globals = [], suffix = "", sidecar, previous, modules = [], idea = false } = {}) {
  if (!ts.version.startsWith("6.")) throw new Error("Expected TypeScript 6")
  const base = dirname(source)
  const options = { ...(context?.options ?? defaultOptions) }
  // Prefer declarations. For a direct JS-only dependency also let TS read
  // its JS and JSDoc, without walking the entire installed dependency tree.
  if (options.allowJs && modules.some(entry=>entry.pkg.startsWith("npm."))) {
    options.maxNodeModuleJsDepth ??= 1
    context = {...context,options:{...context.options,maxNodeModuleJsDepth:options.maxNodeModuleJsDepth}}
  }
  // TS checks output collisions even when emit() only writes to a callback.
  // Use the same root as the project's final TS check. Keep declaration-only
  // cycle isolation independent of any virtual JS output paths.
  if (options.allowJs) {
    options.outDir = join(base, ".kjs-virtual-output")
    if (context?.root) options.rootDir = context.root
  }
  const moduleId = sidecar ? "./" + sidecar : vite ? "virtual:kjs-api" + suffix : "./db.mjs"
  const configured = Object.entries(packages).map(([alias, entry]) => namespace(alias, entry))
  const imports = [...configured], boundary = [...configured]
  const entries = new Map(modules.map(m=>[m.alias,m]))
  const cycles = new Map(), declarations = {}, completions = {}
  const localFiles = new Set()
  const namespaces = {...packages}
  for (const entry of modules) {
    const {source:path,alias,module} = entry
    namespaces[alias] = {package:module,exports:entry.exports}
    // Also supports export-assignment declarations (e.g. node:path) for
    // which TypeScript rejects the shorter export * as namespace syntax.
    const expose = specifier => "import * as "+alias+" from "+JSON.stringify(specifier)+"; export { "+alias+" }"
    if (path) {
      localFiles.add(path)
      const header = isolated(path,readFileSync(path,"utf8"),options)
      if (header !== undefined) cycles.set(path,header)
      imports.push(expose(localSpecifier(base,path)))
      // Use a sibling declaration per source so relative type references,
      // private names and equal export names in two modules stay independent.
      boundary.push(expose(localSpecifier(base,join(dirname(path),alias+".js"))))
    } else {
      imports.push(expose(module))
      boundary.push(expose(module))
    }
  }
  const index = join(base, "__kjs_imports.ts")
  const host = ts.createCompilerHost(options)
  const load = host.getSourceFile
  const input = empty ? "export {}" : readFileSync(source, "utf8")
  // If this entry imports Kotlin, only use its isolated declaration for the
  // first pass. A normal, fully checked TS program follows Kotlin linking.
  let header = vite ? isolated(source,input,options) : undefined, js
  const cycle = header !== undefined
  if (cycle) {
    // Reuse only the isolated first pass. The worker still fingerprints its
    // dependencies and checks the updated implementation against Kotlin.
    if (!modules.length && previous?.cycle && previous.declaration === header) return previous
    source = join(base, "__kjs_exports.d.ts")
  }
  host.getSourceFile = (path, ...args) => {
    if (path === index) return ts.createSourceFile(index, imports.join("\n"), ts.ScriptTarget.ES2022, true)
    if (cycles.has(path)) {
      const file = ts.createSourceFile(path,cycles.get(path),ts.ScriptTarget.ES2022,true,ts.ScriptKind.TS)
      file.isDeclarationFile = true
      return file
    }
    if (path === source && (empty || cycle)) return ts.createSourceFile(source, header ?? input, ts.ScriptTarget.ES2022, true)
    return load(path, ...args)
  }
  const program = ts.createProgram([source, index, ...(context?.roots ?? [])], options, host)
  const diagnostics = ts.getPreEmitDiagnostics(program)
  for (const d of diagnostics) if (d.file?.fileName === index && d.start !== undefined) {
    const statement = d.file.statements.find(s=>d.start>=s.getStart() && d.start<s.end)
    const entry = entries.get(statement?.importClause?.namedBindings?.name.text)
    if (entry) throw importError(entry.sites.values().next().value,ts.flattenDiagnosticMessageText(d.messageText," "))
  }
  checkDiagnostics("Invalid TS API", diagnostics)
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
    if (!statement.moduleSpecifier) continue
    const alias = (statement.importClause?.namedBindings ?? statement.exportClause).name.text
    const imported = entries.get(alias)
    const entry = namespaces[alias]
    const mod = checker.getSymbolAtLocation(statement.moduleSpecifier)
    const members = checker.getExportsOfModule(mod)
    const runtime = symbol => runtimeExport(checker,symbol)
    if (imported && idea) completions[imported.pkg] = members.filter(runtime).map(s=>s.name).sort()
    const lines = (entry.exports ?? members.map(m => m.name)).map(name => {
      const symbol = members.find(s => s.name === name)
      if (imported && (!symbol || !runtime(symbol))) {
        // Preserve the rest of the IDE model. K2 reports the unresolved
        // import on its original identifier, including in an unsaved edit.
        if (idea || !entry.exports) return
        throw importError(imported.sites.get(name), "No named value export '"+name+"' in "+imported.pkg)
      }
      if (!symbol) throw new Error(`No named export ${entry.package}.${name}`)
      return line(symbol, alias, !entry.exports)
    }).filter(Boolean)
    npm.set(alias, render(entry.package, imported?.kotlin ?? "dev.kjs.npm." + packageName(alias), imported?.pkg ?? entry.package, lines))
    if (imported?.source) {
      const path = imported.source
      const declaration = join(dirname(path),alias+".d.ts")
      if (cycles.has(path)) declarations[declaration] = cycles.get(path)
      else {
        const file = program.getSourceFile(path)
        if (!file) throw importError(imported.sites.values().next().value,"TypeScript did not resolve "+path)
        const result = program.emit(file,(f,text)=>{ if (/\.d\.m?ts$/.test(f)) declarations[declaration]=text },undefined,true)
        checkDiagnostics("Cannot emit "+path,result.diagnostics)
        if (!declarations[declaration]) throw importError(imported.sites.values().next().value,"No declaration for "+path)
      }
    }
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
    f.fileName !== source && f.fileName !== index && !localFiles.has(f.fileName)).map(f => f.fileName)
  return { kotlin, ambient, js: vite ? undefined : js, declaration: header, header: header + "\n" + boundary.join("\n"),
    npm, base, cycle, cycles, completions, context: { ...(context ?? {options:defaultOptions}), npm:namespaces, declarations,
      imports:Object.fromEntries(modules.map(m=>[m.pkg,m.alias])) },
    inputs: [...inputs, ...(context?.inputs ?? [])] }
}
