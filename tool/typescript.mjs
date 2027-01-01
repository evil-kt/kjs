import { existsSync } from "node:fs"
import { isAbsolute, join, normalize } from "node:path"
import ts from "typescript"
import { checkDiagnostics } from "../lib/bindings.js"
import { workspaceRoots } from "../lib/runtime-packages.js"

const locks = ["package-lock.json","npm-shrinkwrap.json","node_modules/.package-lock.json",
  "pnpm-lock.yaml","pnpm-workspace.yaml","yarn.lock","bun.lock","bun.lockb","deno.lock","deno.json","deno.jsonc"]
export const lockInputs = root => [root,...workspaceRoots(root)].flatMap(dir=>
  (dir===root ? locks : [...locks,"package.json"]).map(name=>join(dir,name)))

// Resolve npm exports twice. Declaration branches may intentionally point
// elsewhere, but all hosts sharing one Kotlin environment need one JS entry.
const hostConditions = {node:["node"],bun:["bun","node"],browser:["browser","module"]}
export function runtimeTargets(context, specifier, from) {
  if (!context?.hosts?.length || specifier.startsWith("node:")) return []
  const targets=new Map()
  for (const host of context.hosts) {
    const options={...context.options, noDtsResolution:true, allowJs:true,
      moduleResolution:ts.ModuleResolutionKind.Bundler,
      customConditions:[...hostConditions[host],...context.conditions]}
    const mode=context.require ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext
    const file=ts.resolveModuleName(specifier,from,options,ts.sys,undefined,undefined,mode).resolvedModule?.resolvedFileName
    targets.set(host,file)
  }
  if (new Set(targets.values()).size>1) throw Error("Conflicting runtime entries for "+specifier+": "+
    [...targets].map(([host,file])=>host+" → "+(file ?? "unresolved")).join(", ")+". Use separate kotlin.json environments.")
  return [...new Set(targets.values())].filter(Boolean)
}

// Synthetic imports originate in Kotlin. Their mode follows the JS linker,
// not the nearest package.json type of the generated TS file.
export function kotlinResolution(context, base, options, sys) {
  if (!context?.require) return {}
  return {resolveModuleNameLiterals(literals,containingFile,redirected,compilerOptions,source) {
    return literals.map(literal=>{
      const mode=normalize(containingFile)===normalize(base) ? ts.ModuleKind.CommonJS :
        source && ts.getModeForUsageLocation(source,literal,compilerOptions)
      return ts.resolveModuleName(literal.text,containingFile,options,sys,undefined,redirected,mode)
    })
  }}
}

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
        if (file.endsWith(".json")) inputs.add(normalize(file))
        return ts.sys.readFile(file)
      },
      onUnRecoverableConfigFileDiagnostic: d => checkDiagnostics(p.tsconfig, [d]),
    })
    checkDiagnostics(p.tsconfig, parsed.errors.filter(e => e.code !== 18003))
    scripts = parsed.fileNames.map(normalize)
    options = { ...defaults, ...parsed.options }
    // An explicit Node module target owns its resolution default. Injecting
    // Bundler here makes a valid NodeNext consumer fail before FIR runs.
    if (parsed.options.module !== undefined && parsed.options.moduleResolution === undefined)
      delete options.moduleResolution
  }
  const hosts=p.platform.names.filter(name=>Object.hasOwn(hostConditions,name))
  const conditions=options.customConditions ?? []
  if (hosts.length) options.customConditions=[...new Set([...hosts.flatMap(h=>hostConditions[h]),...conditions])]
  // Resolve ambient types relative to the app first, then use the tool's bundled
  // Node / Bun declarations. Never rely on all visible @types being auto-included.
  const roots = new Set(scripts.filter(f => /\.d\.[cm]?ts$/.test(f)))
  for (const name of new Set([...p.platform.types, ...(p.config.typescript?.types ?? []), ...options.types ?? []])) {
    if (isAbsolute(name)) {
      if (!existsSync(name)) throw new Error("Missing declaration " + name)
      roots.add(name)
      p.trace?.types.push({name,path:name})
      continue
    }
    const resolveType = dir => ts.resolveTypeReferenceDirective(name, join(dir, "__kjs.ts"), options, ts.sys).resolvedTypeReferenceDirective
    const type = resolveType(p.root) ?? resolveType(import.meta.dirname)
    if (!type) throw new Error(`Cannot resolve TypeScript type '${name}' in ${p.name}`)
    roots.add(type.resolvedFileName)
    p.trace?.types.push({name,path:type.resolvedFileName})
  }
  options = { ...options, types: [], declaration: true, noEmit: false, noEmitOnError: true,
    composite: false, incremental: false, emitDeclarationOnly: false }
  for (const key of ["configFile", "tsBuildInfoFile", "outDir", "declarationDir", "rootDir", "outFile"]) delete options[key]
  const snapshotInputs = [...new Set([...inputs, ...(p.watches ?? []).filter(f=>f.endsWith(".json")),
    ...lockInputs(p.root)])]
  return p.ts = { options, roots: [...roots], scripts, inputs: [...inputs],snapshotInputs,
    environment: p.name, root: p.root, npm: p.npm, fallback: p.fallback, hosts, conditions,
    require:p.tools.compilerOptions.moduleKind==="commonjs" }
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
