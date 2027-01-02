import { readFileSync } from "node:fs"
import { join, basename, dirname, relative, sep, resolve, normalize } from "node:path"
import ts from "typescript"
import { checkDiagnostics, packageName } from "../lib/bindings.js"
import { typeContext, valueBinding, runtimeTargets, kotlinResolution } from "./typescript.mjs"
import { importSources } from "./project.mjs"
import { importError, runtimeExport, kotlinClasses } from "./imports.mjs"
import { importable, tsSymbol, symbolLines, symbolSpaces, symbolLabel, editorAlias } from "./symbols.mjs"
import { exportLocations, isolatedLocations, resultLocations } from "./export-locations.mjs"
import { callHints } from "./call-hints.mjs"
import { bindModules, bindNpmExport } from "./bindings.mjs"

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
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(fn.name)) {
    throw new Error("Expected a named function export, found " + fn.name)
  }
  const required = signatures.map(sig => {
    // The TypeScript receiver is never a JS argument. Keep other overloads
    // usable even if the receiver itself needs the checker.
    const params = sig.getDeclaration().parameters.filter(p=>p.name.getText()!=="this")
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
        // A pure void callback discards any result. Any? preserves a
        // synchronous return value without coercing it to Kotlin Unit, and
        // has no unbound result variable when a draft contains a typo.
        const ignored = callbacks.every(s => s[0].getReturnType().flags & ts.TypeFlags.Void)
        const result = ignored ? "Any?" : "R" + i
        if (!ignored) vars.push(result)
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
    ...(functions.some(f=>f.includes("typealias ")) ?
      ['@file:Suppress("UNUSED_TYPEALIAS_PARAMETER")'] : []),
    `@file:JsModule(${JSON.stringify(module)})`, "package " + pkg, "", ...functions, "",
  ].join("\n")
}

export function projectApi(p, previous, { idea = false, watch } = {}) {
  if (!p.imports) importSources(p,{allowEmpty:true})
  const modules = p.imports.entries.filter(entry=>!entry.loader)
  const tsContext = typeContext(p)
  watch?.(tsContext.snapshotInputs)
  watch?.(tsContext.roots)
  const empty = !p.api && !Object.keys(p.npm).length && !p.globals.length && !modules.length
  const api = empty ?
    { base: p.src, kotlin: "", header: "", npm: new Map(), inputs: [...tsContext.inputs, ...tsContext.roots],
      context: tsContext, empty: true } :
    generate(p.api ?? join(p.root, "__empty.ts"), p.npm, { vite: true, empty: !p.api,
      trackTypes:!idea && p.hmr && p.perFile && !p.imports.plugins.length,
      context: tsContext, globals: p.globals, suffix: p.multi ? "/" + p.name : "", sidecar: p.sidecar,
      previous:p.imports.plugins.length ? undefined : previous, modules, idea, watch, plugins:p.imports.plugins,
      kotlin:p.imports.kotlin, virtual:p.virtualSources, usedGlobals:p.imports.globals, owner:(p.manifestData.name ?? "")+"/"+p.module, projection:p.tools.projection })
  try { return bindModules(p,api,idea) }
  finally { watch?.(api.inputs) } // includes plugin watchFile inputs, even on failure
}

function localSpecifier(base, path) {
  const specifier = relative(base,path).split(sep).join("/").replace(/\.ts$/, ".js").replace(/\.mts$/, ".mjs")
  return specifier.startsWith("../") ? specifier : "./" + specifier
}

function isolated(path, input, options, mappings) {
  if (!ts.preProcessFile(input).importedFiles.some(f => /^virtual:kotlin(\/|$)|\.kt$/.test(f.fileName))) return
  const result = ts.transpileDeclaration(input, {fileName:path,
    compilerOptions:{...options, allowJs:false, checkJs:false, ...(mappings && {declarationMap:true})},reportDiagnostics:true})
  checkDiagnostics("Cannot isolate TS exports in the Kotlin cycle: "+path,result.diagnostics ?? [])
  if (!mappings) return result.outputText
  const header=result.outputText.replace(/\/\/# sourceMappingURL=[^\r\n]*$/,"")
  mappings.set(path,isolatedLocations(path,input,header,result.sourceMapText))
  return header
}

// Preserve class identity for a named type import even before K2 links the
// first .d.mts. Binding a synthetic declaration is local to this TS Program.
// Only its Kotlin ClassId travels to FIR. The final check uses the original
// TS source and actual, newly emitted Kotlin declaration.
function cycleHeader(text,path,boundary,files,aliases,refs,locations) {
  const src=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS)
  for (const stmt of [...src.statements].reverse()) {
    if (!ts.isImportDeclaration(stmt)) continue
    const id=stmt.moduleSpecifier.text
    if (!/^virtual:kotlin(\/|$)|\.kt$/.test(id)) continue
    const names=stmt.importClause?.namedBindings
    if (!names || !ts.isNamedImports(names) || stmt.importClause.name)
      throw Error("Use a named Kotlin class import for the public type in "+path)
    const fields=[]
    for (const item of names.elements) {
      const key=(item.propertyName ?? item.name).text
      const matches=files().filter(d=>d.name===key && (id.startsWith("virtual:") || d.file===resolve(dirname(path),id)))
      if (matches.length!==1) throw Error(path+" cannot resolve a unique Kotlin class "+key+" from "+id)
      const target=matches[0]
      const scope=aliases[boundary] ??= Object.create(null)
      scope[item.name.text]=target.fqn
      refs.push({...target,source:path,id})
      fields.push("interface "+item.name.text+" { readonly __kjs_class: unique symbol }")
    }
    const replacement=fields.join("\n")
    locations?.replaced(stmt.getStart(src),stmt.end,replacement.length)
    text=text.slice(0,stmt.getStart(src))+replacement+text.slice(stmt.end)
  }
  return text
}

export function generate(source, packages = {}, { kotlin:ktFiles=[], virtual, usedGlobals, vite = false, empty = false, context, globals = [], suffix = "", sidecar, previous, modules = [], plugins = [], idea = false, owner = "", projection = true, watch, trackTypes=false } = {}) {
  if (!ts.version.startsWith("6.")) throw new Error("Expected TypeScript 6")
  const base = dirname(source)
  source=normalize(source)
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
  const cycles = new Map(), declarations = {}, completions = {}, importLabels = {}
  const localFiles = new Set()
  const mappings = idea ? new Map() : undefined
  let classes
  const classNames=()=>classes ??= kotlinClasses(ktFiles,virtual)
  const aliases={}, refs=[], staged=new Map()
  const namespaces = Object.fromEntries(Object.entries(packages).map(([name,entry])=>[name,{...entry}]))
  for (const entry of modules) {
    const {source:path,alias,module} = entry
    namespaces[alias] = {package:module,exports:entry.exports}
    // Also supports export-assignment declarations (e.g. node:path) for
    // which TypeScript rejects the shorter export * as namespace syntax.
    const expose = specifier => "import * as "+alias+" from "+JSON.stringify(specifier)+"; export { "+alias+" }"
    if (path) {
      localFiles.add(path)
      const header = isolated(path,readFileSync(path,"utf8"),options,mappings)
      if (header !== undefined) {
        cycles.set(path,header)
        staged.set(path,cycleHeader(header,path,join(dirname(path),alias+".d.ts"),classNames,aliases,refs,mappings?.get(path)))
      }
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
  Object.assign(host,kotlinResolution(context,index,options,host))
  // Package exports, type conditions and the nearest package "type" can
  // redirect resolution without touching a single .ts file.
  const manifests = new Set()
  const read = host.readFile
  host.readFile = file=>{
    const text=read(file)
    if (text!==undefined && basename(file)==="package.json") manifests.add(file)
    return text
  }
  const load = host.getSourceFile
  const input = empty ? "export {}" : readFileSync(source, "utf8")
  // If this entry imports Kotlin, only use its isolated declaration for the
  // first pass. A normal, fully checked TS program follows Kotlin linking.
  let header = vite ? isolated(source,input,options) : undefined, js
  const cycle = header !== undefined
  const originalHeader=header
  if (cycle) {
    // Reuse only the isolated first pass. The worker still fingerprints its
    // dependencies and checks the updated implementation against Kotlin.
    header=cycleHeader(header,source,join(base,"__kjs_boundary__.d.ts"),classNames,aliases,refs)
    if (!refs.length && !modules.length && previous?.cycle && !previous.dependencyTypes?.size && previous.declaration === header) return previous
    source = join(base, "__kjs_exports.d.ts")
  }
  host.getSourceFile = (path, ...args) => {
    const key=normalize(path)
    if (key === index) return ts.createSourceFile(path, imports.join("\n"), ts.ScriptTarget.ES2022, true)
    if (cycles.has(key)) {
      const file = ts.createSourceFile(path,staged.get(key),ts.ScriptTarget.ES2022,true,ts.ScriptKind.TS)
      file.isDeclarationFile = true
      return file
    }
    if (key === source && (empty || cycle)) return ts.createSourceFile(path, header ?? input, ts.ScriptTarget.ES2022, true)
    return load(path, ...args)
  }
  const program = ts.createProgram([source, index, ...(context?.roots ?? [])], options, host)
  const diagnostics = ts.getPreEmitDiagnostics(program)
  // A dependency can change a result without changing the entry's text.
  // Make it possible to fix that dependency even if this first build fails.
  const inputs = program.getSourceFiles().filter(f => !program.isSourceFileDefaultLibrary(f) &&
    ![source,index].includes(normalize(f.fileName)) && !localFiles.has(normalize(f.fileName))).map(f => normalize(f.fileName))
  watch?.(inputs)
  watch?.(manifests)
  for (const d of diagnostics) if (d.file && normalize(d.file.fileName) === index && d.start !== undefined) {
    const statement = d.file.statements.find(s=>d.start>=s.getStart() && d.start<s.end)
    const entry = entries.get(statement?.importClause?.namedBindings?.name.text)
    if (entry) throw importError(entry.sites.values().next().value,ts.flattenDiagnosticMessageText(d.messageText," "))
  }
  checkDiagnostics("Invalid TS API", diagnostics)
  // Keep watching the real implementation and checking it on each edit.
  // For transitive ES modules the Kotlin compiler consumes the declared
  // surface. Global augmentation, plugins and third-party packages may
  // depend on more than that surface, so retain their full fingerprints.
  const dependencyTypes = new Map()
  if (trackTypes && context?.root && !options.stripInternal) for (const path of inputs) {
    if (!path.startsWith(context.root+sep) || path.includes("/node_modules/") || !/\.m?ts$/.test(path)) continue
    const dep = program.getSourceFile(path)
    if (!dep || dep.isDeclarationFile || !ts.isExternalModule(dep) || dep.moduleAugmentations?.length) continue
    let types
    const result=program.emit(dep,(out,text)=>{ if (/\.d\.m?ts$/.test(out)) types=text },undefined,true)
    if (types && !result.emitSkipped && !result.diagnostics.length)
      dependencyTypes.set(path,{text:dep.text,types})
  }
  const checker = program.getTypeChecker()
  const file = program.getSourceFile(source)
  const exports = checker.getExportsOfModule(checker.getSymbolAtLocation(file))
  function line(s, prefix, auto = false) {
    if (!/^[A-Za-z_]\w*$/.test(s.name) || (prefix === "local" && s.name === "default") || !(s.flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Alias))) return
    if (checker.getTypeOfSymbolAtLocation(s, file).getCallSignatures().length) {
      try { return signature(checker, s, file) }
      catch (error) { if (!auto) throw error }
    }
    return valueBinding(checker, s, s.name, prefix)
  }
  // Explicitly configured classes use the same frontend as import-driven
  // modules. Keep existing function contracts and ambient bindings stable.
  const apiSymbols=[], symbols=[], hints=Object.create(null)
  const typeNames=Object.create(null), editorBindings=new Map(), firBindings=new Map()
  const aliasesForEditor=new Map(), aliasesForCompiler=new Map()
  function declaration(record,ordinary) {
    const text=symbolLines(record,ordinary)
    const editor=idea && editorAlias(record,typeNames)
    if (editor) aliasesForEditor.set(text,editor)
    const alias=editorAlias(record,typeNames,true)
    if (alias) aliasesForCompiler.set(text,record.value?.view ? alias+
      '\n@JsName('+JSON.stringify(record.export)+') internal external val __kjs_'+record.value.view+': dev.kjs.jsinfer' : alias)
    return text
  }
  function moduleText(file,id,pkg,label,lines) {
    if (lines.some(line=>aliasesForEditor.has(line)))
      editorBindings.set(file,render(id,pkg,label,lines.map(line=>aliasesForEditor.get(line) ?? line)))
    if (lines.some(line=>aliasesForCompiler.has(line)))
      firBindings.set(file,render(id,pkg,label,lines.map(line=>aliasesForCompiler.get(line) ?? line)))
    return render(id,pkg,label,lines)
  }
  const navigation=new Map(), navigationInputs=new Set(), memberNavigation=new Map()
  const locations=idea && exportLocations(navigationInputs,mappings)
  function useNamedBinding(s,selected=false) {
    if (!projection || !owner || !importable(checker,s)) return false
    const {symbol,type,value}=symbolSpaces(checker,s)
    return !!(symbol.flags & ts.SymbolFlags.Class) || (selected && type && !value) ||
      (value && checker.getTypeOfSymbolAtLocation(symbol,file).getConstructSignatures().length>0)
  }
  const kotlin = moduleText("Local.kt",moduleId, "dev.kjs.tables", basename(source),exports.map(s=>{
    if (!useNamedBinding(s)) {
      const kotlin=line(s,"local")
      if (idea && kotlin) hints["dev.kjs.tables."+s.name]=callHints(checker,s,kotlin)
      return kotlin
    }
    const route={pkg:"dev.kjs.tables",alias:"",module:moduleId,source}
    const record=tsSymbol(checker,route,s,context.root,owner)
    apiSymbols.push(record)
    symbols.push(record)
    return declaration(record,()=>line(s,"local"))
  }).filter(Boolean))
  const globalHeader=[]
  const ambient = globals.length ? ["package dev.kjs.globals", ...globals.map(name => {
    if (!/^[A-Za-z_]\w*$/.test(name)) throw new Error("Invalid global name " + name)
    const symbol = checker.resolveName(name, file, ts.SymbolFlags.Value, false)
    if (!symbol) throw new Error("Unknown platform global " + name)
    if (owner && projection && (usedGlobals?.has(name) || usedGlobals?.has("*"))) {
      const record=tsSymbol(checker,{pkg:"dev.kjs.globals",module:"",alias:""},symbol,context.root,owner)
      const exported="__kjs_global_"+name
      globalHeader.push("export declare const "+exported+": typeof "+name+";")
      symbols.push(record)
      if (record.value?.kind==="function") return signature(checker,symbol,file)
      apiSymbols.push({...record,global:name,export:exported})
      return symbolLines({...record,type:null},()=>valueBinding(checker,symbol,name,"global"))
    }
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
    if (!imported?.source && members.some(m=>(!entry.exports || entry.exports.includes(m.name)) && symbolSpaces(checker,m).value)) {
      try { entry.runtimeTargets=runtimeTargets(context,entry.package,index) }
      catch (e) {
        if (imported) throw importError(imported.sites.values().next().value,e.message)
        throw e
      }
    }
    const runtime = symbol => runtimeExport(checker,symbol)
    const visible = imported && projection ? symbol=>importable(checker,symbol) : runtime
    if (imported && idea) {
      completions[imported.pkg] = members.filter(visible).map(s=>s.name).sort()
      importLabels[imported.pkg] = Object.fromEntries(members.filter(visible).map(s=>[s.name,symbolLabel(checker,s)]))
    }
    const records = []
    // A plugin can provide companion declarations next to a real export.
    // A real npm name always wins. Never invent a JS import for a companion.
    const moduleExports=new Set(members.map(m=>m.name))
    const requests=entry.exports ?? [...moduleExports]
    const selected=imported && projection && entry.exports ? requests.map(name=>{
      if(moduleExports.has(name)) return name
      const owners=new Set(plugins.map(p=>p.dslOwner?.(name,{module:imported.pkg,exports:moduleExports})).filter(n=>n && moduleExports.has(n)))
      if(owners.size>1) throw Error("Ambiguous DSL companion "+name)
      return [...owners][0]??name
    }):requests
    const lines = [...new Set(selected)].map(name => {
      const symbol = members.find(s => s.name === name)
      if (imported && (!symbol || !visible(symbol))) {
        // Preserve the rest of the IDE model. K2 reports the unresolved
        // import on its original identifier, including in an unsaved edit.
        if (idea || !entry.exports) return
        throw importError(imported.sites.get(name), "No named value export '"+name+"' in "+imported.pkg)
      }
      if (!symbol) throw new Error(`No named export ${entry.package}.${name}`)
      const route = imported ?? {pkg:"dev.kjs.npm."+alias,alias,module:entry.package}
      function withHints(kotlin) {
        if (idea && kotlin) {
          const targets=locations(checker,symbol)
          if (!navigation.has(alias)) navigation.set(alias,[])
          for (const target of targets) navigation.get(alias).push({name,...target})
          if (!route.source && entry.exports) {
            const available=resultLocations(program,checker,symbol,locations)
            if (available.length) {
              if (!memberNavigation.has(alias)) memberNavigation.set(alias,[])
              for (const point of available) memberNavigation.get(alias).push({name,...point})
            }
          }
          const items=callHints(checker,symbol,kotlin)
          if (items.length) hints[route.pkg+"."+name]=items
        }
        return kotlin
      }
      if (!projection || !imported && !useNamedBinding(symbol,!!entry.exports)) return withHints(line(symbol, alias, !entry.exports))
      let record
      try {
        record = tsSymbol(checker,route,symbol,context.root,owner)
        if (imported?.pkg.startsWith("npm.") && plugins.length)
          record=bindNpmExport(plugins,record,program,symbolSpaces(checker,symbol).symbol,symbol,inputs,moduleExports)
      }
      catch (error) {
        if (!imported) throw error
        throw importError(imported.sites.get(name) ?? imported.sites.get("*"),error.message)
      }
      records.push(record)
      symbols.push(record)
      return withHints(declaration(record,()=>line(symbol, alias, !entry.exports)))
    }).filter(Boolean)
    if (records.length) entry.symbols = records
    npm.set(alias, moduleText("Npm_"+alias+".kt",entry.package, imported?.kotlin ?? "dev.kjs.npm." + packageName(alias), imported?.pkg ?? entry.package, lines))
    if (imported?.source) {
      const path = imported.source
      const declaration = join(dirname(path),alias+".d.ts")
      if (cycles.has(path)) declarations[declaration] = staged.get(path)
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
  return { kotlin, ambient, hints, typeNames, ...(idea ? {navigation,memberNavigation,navigationInputs,editorBindings} : {}),
    firBindings,
    js: vite ? undefined : js, declaration: originalHeader ?? header, refs, header: [header,...globalHeader,...boundary].join("\n")+"\n",
    npm, base, cycle, cycles, completions, symbols, context: { ...(context ?? {options:defaultOptions}), npm:namespaces, owner, aliases, apiSymbols, declarations, importLabels,
      imports:Object.fromEntries(modules.map(m=>[m.pkg,m.alias])) },
    dependencyTypes, inputs: [...new Set([...inputs,...manifests,...(context?.inputs ?? [])])] }
}
