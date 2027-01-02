import { existsSync } from "node:fs"
import { basename, dirname, join, relative, resolve, sep, normalize } from "node:path"
import { globSync } from "tinyglobby"
import picomatch from "picomatch"
import { typeContext, lockInputs } from "./typescript.mjs"
import { discoverImports } from "./imports.mjs"
import { bindingPlugins } from "./bindings.mjs"
import { kotlinInputs } from "./virtual-sources.mjs"
import { validateVersions, versions } from "../lib/toolchain.js"
import { resolveKotlinPackages, uniqueLibraries } from "../lib/packages.js"
import { resolveStdlib,verifyRuntimeGraph } from "./stdlib.mjs"
import { enumValue, localKlibs, projectRoot, readEnvironment, readJSON, record, resolvePlatforms, strings, validate } from "./config.mjs"

const ignored = ["**/node_modules/**", "**/.git/**", "**/.kjs/**", "**/.kjs-idea/**", "**/dist/**", "**/.idea/**"]
const identifier = /^[A-Za-z_][\w-]*$/
const validateName = value => {
  if (typeof value !== "string" || !identifier.test(value) || value === "kotlin") throw new Error("Invalid module name: " + value)
  return value
}

function compilerSettings(platform, env) {
  const compiler = { version: versions.kotlin, moduleKind: "es", target: "es2015", main: "noCall",
    generateDts: true, sourceMap: false, ...platform.defaults, ...env.compilerOptions }
  enumValue("target", compiler.target, ["es5", "es2015", "es2020"])
  enumValue("main", compiler.main, ["call", "noCall"])
  enumValue("moduleKind", compiler.moduleKind, ["es", "commonjs", "plain", "amd", "umd"])
  for (const key of ["generateDts", "sourceMap"]) if (typeof compiler[key] !== "boolean") throw new Error("Expected boolean " + key)
  for (const key of ["languageVersion", "apiVersion"]) {
    if (compiler[key] !== undefined && !/^\d+\.\d+$/.test(compiler[key])) throw new Error("Expected major.minor for " + key)
  }
  for (const key of ["optIn", "freeCompilerArgs"]) strings(compiler[key], key)
  for (const arg of compiler.freeCompilerArgs ?? []) {
    if (/^-Xir-(?:dce(?:-|=|$)|minimized-member-names(?:=|$)|per-(?:file|module)=)/.test(arg))
      throw Error("Managed JS linker argument "+arg+". Leave tree shaking and name minification to the JS bundler.")
    if (/^(?:@|-{1,2}(?:Xplugin|Xcompiler-plugin|P|libraries|ir-output-dir|ir-output-name|Xinclude|Xfriend-modules|Xir-produce-\S+|Xallow-kotlin-package)(?:=|$))/.test(arg)) {
      throw new Error("Managed compiler argument cannot be overridden: " + arg)
    }
  }
  return compiler
}

function stringMap(value, name) {
  if (value === undefined) return {}
  for (const [key, v] of Object.entries(record(value, name))) {
    if (typeof v !== "string" || !key) throw new Error("Expected string option " + name + "." + key)
  }
  return value
}
function tsImports(env, pkg, platform) {
  const npm = Object.create(null)
  const auto = [...platform.modules, ...strings(env.bindings?.modules, "bindings.modules")]
  const automatic = Object.create(null)
  for (const id of auto) {
    const key = id.replace(/^node:/, "").replace(/\W/g, "_")
    if (automatic[key] && automatic[key].package !== id)
      throw Error("Conflicting bindings.modules alias '"+key+"' for "+automatic[key].package+" and "+id+
        ". Use distinct aliases in typescript.npm.")
    automatic[key] = { package: id }
  }
  const entries = { ...automatic, ...env.npm, ...env.typescript?.npm }
  for (const [alias, value] of Object.entries(entries)) {
    const entry = Array.isArray(value) ? { package: alias, exports: value } : value
    const id = entry.package.split("/").slice(0, entry.package.startsWith("@") ? 2 : 1).join("/")
    if (!id.startsWith("node:") && !pkg.dependencies?.[id] && !pkg.devDependencies?.[id] && !pkg.optionalDependencies?.[id]) {
      throw new Error(`Declare ${id} in package.json before importing it in Kotlin`)
    }
    if (env.dependencies && !env.dependencies.includes(id) && !auto.includes(entry.package)) continue
    if (entry.exports !== undefined) strings(entry.exports, "npm." + alias)
    npm[alias] = entry
  }
  return npm
}

// The resident FIR and IR APIs follow the locked compiler version.
// Other supported versions use their standalone driver for each rebuild.
export const supportsResidentCompiler = version => version === versions.kotlin

function makeProject(root, pkg, config, inputs, multi, legacy, dev, inspect, trace) {
  const name = validateName(config.name ?? (legacy ? config.module : undefined) ?? "app")
  const module = validateName(config.output?.name ?? name)
  const kind = enumValue("output.type", config.output?.type ?? "library", ["library", "application", "klib", "check"])
  const platform = resolvePlatforms(root, pkg, legacy ? ["browser"] : config.platform ?? [], trace)
  const local = localKlibs(config.localKlibs)
  const compiler = compilerSettings(platform, config)
  const args = compiler.freeCompilerArgs ?? []
  const esm = compiler.moduleKind === "es" && compiler.target !== "es5"
  const linked = kind === "library" || kind === "application"
  const moduleOutput = args.includes("-Xir-per-module")
  if (args.includes("-Xir-per-file") && (!esm || moduleOutput))
    throw Error("-Xir-per-file requires ESM, ES2015+ and no -Xir-per-module")
  const perFile = linked && esm && !moduleOutput
  const sharedStdlib = linked && esm && platform.names.includes("kotlin")
    ? resolveStdlib(root, pkg, compiler, perFile) : undefined
  if (kind === "application" && !config.compilerOptions?.main && !platform.defaults.main) compiler.main = "call"
  const lists = {}
  for (const k of ["dependencies", "ksp", "compilerPlugins", "plugins", "trustedPlugins", "dependsOn", "friends"]) {
    if (config[k] !== undefined && !(legacy && k === "ksp")) lists[k] = strings(config[k], k)
  }
  const options = { ...lists, kotlin: compiler.version, platforms: platform.names, compilerPlugins: lists.compilerPlugins?.filter(id => id !== "kjs") }
  const packages = resolveKotlinPackages(root, pkg, legacy ? undefined : options, inspect,
    trace && (item=>trace.packages.push(item)))
  if (!sharedStdlib?.managed) verifyRuntimeGraph(sharedStdlib,packages)
  const compilerPluginOptions = {}
  for (const [id, opts] of Object.entries(record(config.compilerPluginOptions ?? {}, "compilerPluginOptions"))) {
    if (!/^[\w.-]+$/.test(id)) throw new Error("Invalid compiler plugin id " + id)
    compilerPluginOptions[id] = stringMap(opts, id)
  }
  const runtime = enumValue("runtime", config.runtime ?? "auto", ["auto","system","managed"])
  const java = config.java === undefined ? undefined : resolve(root,config.java)
  const tools = { projectRoot:root, perFile, sharedStdlib, coroutines:config.coroutines, runtime, java, kotlin: legacy ? config.kotlin ?? versions.kotlin : compiler.version,
    ksp: legacy ? config.ksp : undefined, packages, platforms: platform.names,
    libraries: config.libraries, platformLibraries: uniqueLibraries([...platform.libraries,...local.libraries]), compilerOptions: compiler,
    kspOptions: stringMap(config.kspOptions, "kspOptions"), compilerPluginOptions, projection: config.compilerPlugins === undefined ||
      config.compilerPlugins.includes("kjs") }
  const providers = packages.filter(pkg=>pkg.plugins?.length)
  if (!inspect && providers.length && (!tools.projection || !platform.names.includes("kotlin")))
    throw Error("Binding plugins "+providers.map(pkg=>pkg.name).join(", ")+" require the kotlin platform and kjs in compilerPlugins. Disable with plugins: [].")
  validateVersions(tools)
  uniqueLibraries([...tools.platformLibraries, ...packages.flatMap(pkg => pkg.libraries)])
  const include = config.include ?? ["src/**/*.kt"]
  const exclude = [...ignored, ...(config.exclude ?? [])]
  if (!include.length) throw new Error("Empty include for " + name)
  const dirs = [...new Set(include.map(pattern => {
    const literal = picomatch.scan(pattern).base
    return resolve(root, literal.endsWith(".kt") ? dirname(literal) : literal)
  }))]
  const roots = dirs.filter(dir => !dirs.some(other => dir !== other && dir.startsWith(other + sep)))
  const src = roots.length === 1 ? roots[0] : root
  const api = config.typescript?.api ?? (config.api ? resolve(root, config.api) : undefined)
  if (api && (!/\.m?[jt]s$/.test(api) || !existsSync(api))) throw new Error("Missing TS/JS api: " + api)
  const npm = tsImports(config, pkg, platform)
  const fallback = enumValue("typescript.fallback", config.typescript?.fallback ?? "typescript", ["typescript", "dynamic", "error"])
  const cache = multi ? join(root, ".kjs/modules", name) : join(root, ".kjs")
  const hmr = dev && supportsResidentCompiler(tools.kotlin) && tools.projection &&
    kind === "library" && !config.output?.dir && platform.names.includes("browser") && compiler.moduleKind === "es" &&
    compiler.generateDts && (packages.some(pkg => pkg.hmr) || perFile && platform.names.includes("kotlin"))
  const output = join(cache, hmr ? "dev" : "current")
  const es = compiler.moduleKind === "es"
  const file = module + (es ? ".mjs" : ".js")
  const dts = module + (es ? ".d.mts" : ".d.ts")
  const globals = [...new Set([...platform.globals, ...strings(config.bindings?.globals, "bindings.globals")])]
  const tsconfig = config.typescript?.config ?? (!multi && existsSync(join(root,"tsconfig.json")) ? join(root,"tsconfig.json") : undefined)
  if (tsconfig && !existsSync(tsconfig)) throw new Error("Missing tsconfig " + tsconfig)
  const watches = [...new Set([...inputs, ...local.paths, ...platform.sources, ...packages.map(pkg => pkg.manifest),
    ...platform.libraries.map(lib=>lib.path), ...packages.flatMap(pkg=>pkg.libraries.map(lib=>lib.path)),
    ...packages.flatMap(pkg=>[...pkg.processors,...pkg.compilerPlugins].map(item=>item.path)),
    ...packages.flatMap(pkg=>pkg.plugins ?? []),
    ...(sharedStdlib ? [sharedStdlib.manifest,sharedStdlib.klib,sharedStdlib.layout,sharedStdlib.js,
      ...(sharedStdlib.perFile ? [sharedStdlib.perFile] : [])] : []),
    join(root, "package.json"), join(root,"kotlin.json"), ...lockInputs(root),
    ...(tsconfig ? [tsconfig] : !multi ? [join(root,"tsconfig.json")] : [])])]
  const outputDir = config.output?.dir
  if (outputDir && (outputDir === root || [".kjs", ".kjs-idea", "node_modules"].some(folder =>
    outputDir === join(root,folder) || outputDir.startsWith(join(root,folder) + sep)))) throw new Error("Invalid output.dir " + outputDir)
  if (outputDir && outputDir.startsWith(root + sep)) exclude.push(relative(root, outputDir) + "/**")
  const standalone = kind === "application" || !!outputDir || !platform.names.includes("browser")
  const sidecar = api && standalone ? module + (es ? ".api.mjs" : ".api.cjs") : undefined
  return { root, name, module, src, roots, include, exclude, cache, output, outputDir, kind, api, npm, tools, hmr, perFile, multi, fallback,
    localKlibs:local.libraries, legacy, manifest: join(root,"package.json"), manifestData:pkg, watches, configInputs:inputs, config, platform, tsconfig, globals, standalone, sidecar,
    dependsOn: lists.dependsOn ?? [], friends: lists.friends ?? [], dependencies: [],
    js: join(output, file), types: join(output, dts), klib: join(cache, "current", module + ".klib") }
}

export function environmentsAt(path, { dev = false, inspect = false, explain = false, aliases, typesOnly = false, standalone } = {}) {
  const root = projectRoot(path)
  const file = join(root, "kotlin.json")
  const manifest = join(root, "package.json")
  const pkg = existsSync(manifest) ? readJSON(manifest) : {}
  const legacy = !existsSync(file)
  const raw = legacy ? pkg.kjs : readJSON(file)
  if (!legacy) validate("kotlin", raw, file)
  if (legacy && (!raw || raw.format || (raw.platforms && !raw.module))) throw new Error("Missing kotlin.json in " + root + ". Run kjs init.")
  const multi = Array.isArray(raw)
  const entries = multi ? raw : [raw]
  if (!entries.length) throw new Error("kotlin.json must declare at least one environment")
  const map = new Map()
  const outputs = new Set()
  for (const entry of entries) {
    const trace = explain && inspect ? {settings:Object.create(null),platforms:[],packages:[],types:[]} : undefined
    const { env, inputs } = legacy ? { env: record(entry, "package.json.kjs"), inputs: [] } : readEnvironment(file, record(entry, file), root, trace)
    if (trace && legacy) for (const key of Object.keys(env)) trace.settings[key]=[manifest]
    if (multi && (!env.name || !env.include?.length)) throw new Error("Each environment needs name and include in " + file)
    if (env.compilerPlugins !== undefined) strings(env.compilerPlugins, "compilerPlugins")
    let p
    try { p = makeProject(root, pkg, env, inputs, multi, legacy, dev, inspect, trace) }
    catch (error) { error.environment=env.name ?? env.module ?? "app"; throw error }
    if (trace) p.trace=trace
    if (standalone!==undefined && ["application","library"].includes(p.kind)) {
      p.standalone=standalone
      const suffix=p.tools.compilerOptions.moduleKind==="es" ? ".mjs" : ".cjs"
      p.sidecar=p.api && standalone ? p.module+".api"+suffix : undefined
    }
    if (typesOnly) {
      // Defer caller diagnostics to tsc without replacing a checked build.
      p.cache = join(root,".kjs/ts",p.name)
      p.output = join(p.cache,"current")
      p.js = join(p.output,basename(p.js))
      p.klib = join(p.output,basename(p.klib))
      p.types = join(p.output,basename(p.types))
      p.outputDir = undefined
      p.typesOnly = true
    }
    if (aliases) p.aliases = aliases
    if (map.has(p.name)) throw new Error("Duplicate environment " + p.name)
    if (p.outputDir) {
      const key = join(p.outputDir, p.module)
      if (outputs.has(key)) throw new Error("Conflicting output path " + key)
      outputs.add(key)
    }
    map.set(p.name, p)
  }
  const ordered = [], visiting = new Set()
  function visit(p) {
    if (visiting.has(p)) throw new Error("Circular dependsOn: " + [...visiting, p].map(x => x.name).join(" -> "))
    if (ordered.includes(p)) return
    visiting.add(p)
    for (const name of p.friends) if (!p.dependsOn.includes(name)) throw new Error("friends must also be in dependsOn: " + name)
    for (const name of p.dependsOn) {
      const dep = map.get(name)
      if (!dep || dep.kind === "check") throw new Error("Unknown or check-only dependency " + name + " of " + p.name)
      visit(dep)
      p.dependencies = [...new Set([...p.dependencies, ...dep.dependencies, dep])]
    }
    // A KLIB is not a fat archive. Its dependents need the same coroutine
    // libraries at link time, even when they import no coroutine API directly.
    const needsCoroutines = p.dependencies.find(dep => dep.tools.coroutines)
    if (needsCoroutines) {
      if (p.config.coroutines === false) throw Error(p.name+" disables coroutines required by "+needsCoroutines.name)
      p.tools.coroutines = true
      validateVersions(p.tools)
    }
    p.tools.moduleLibraries = p.dependencies.map(dep => dep.klib)
    if (new Set(p.dependencies.map(dep => dep.module)).size !== p.dependencies.length || p.dependencies.some(dep => dep.module === p.module)) {
      throw new Error("Conflicting Kotlin module names in dependencies of " + p.name)
    }
    p.tools.friends = p.friends.map(name => map.get(name).klib)
    p.tsModules = Object.fromEntries([...map.values()].filter(v => ["library","application"].includes(v.kind))
      .map(v => ["virtual:kotlin/" + v.name, v.types]))
    visiting.delete(p)
    ordered.push(p)
  }
  for (const p of map.values()) visit(p)
  return ordered
}

// Hash the resolved environment, not sibling entries in the same kotlin.json.
// The config files remain watch inputs even when an override masks an edit.
export function environmentKey(p) {
  const { extends: bases, $schema, ...config } = p.config
  const { notes, ...platform } = p.platform
  return JSON.stringify([p.name,p.kind,p.cache,p.hmr,p.tsconfig,config,platform,p.tools])
}

// The graph is topologically ordered. A change propagates only to consumers
// of the affected environment. Other inputs (locks, plugins, etc.) remain
// conservative for every environment that actually watches them.
export function affectedEnvironments(previous, next, file) {
  const old = new Map(previous.map(p=>[p.name,p]))
  const affected = new Set()
  const external = p=>p.watches.includes(file) && !p.configInputs.includes(file)
  for (const p of next) {
    const before = old.get(p.name)
    if (!before || external(p) || external(before) || environmentKey(p)!==environmentKey(before) ||
        p.dependsOn.some(name=>affected.has(name))) affected.add(p.name)
    old.delete(p.name)
  }
  for (const name of old.keys()) affected.add(name)
  return affected
}

// Shared serializable settings for CLI inspection and IDE import.
export function environmentSettings(p) {
  return {
    name:p.name, module:p.module, include:p.include, exclude:p.exclude, platforms:p.platform.names,
    platformNotes:p.platform.notes, localKlibs:p.localKlibs,
    kind:p.kind, output:p.outputDir ?? p.output, perFile:p.perFile, runtime:p.tools.runtime, java:p.tools.java,
    kotlinVersion:p.tools.kotlin, coroutines:!!p.tools.coroutines, projection:p.tools.projection,
    selection:Object.fromEntries(["dependencies","ksp","compilerPlugins","plugins","trustedPlugins"].map(key=>
      [key,p.config[key] ?? (p.legacy && key==="trustedPlugins" ? [] : null)])),
    options:p.tools.compilerOptions, typescript:{ fallback:p.fallback, config:p.tsconfig },
    dependsOn:p.dependsOn, friends:p.friends
  }
}

export function selectProject(projects, name) {
  const p = name ? projects.find(p => p.name === name) : projects.find(p => p.name === "app") ??
    projects.find(p => p.kind === "library" && p.tools.platforms.includes("browser")) ??
    projects.find(p => p.kind === "library" || p.kind === "application") ?? projects[0]
  if (!p) throw new Error("Unknown Kotlin environment " + name)
  return p
}
export function projectAt(path, options = {}) {
  return selectProject(environmentsAt(path, options), options.env)
}
export function matches(p, path) {
  const file = relative(p.root, path).split(sep).join("/")
  return picomatch(p.include, { ignore: p.exclude, dot: true })(file)
}
export function isGenerated(p,file) {
  return [join(p.root,".kjs"),join(p.root,".kjs-idea"),p.outputDir].some(dir=>dir && (file===dir || file.startsWith(dir+sep)))
}

export function sources(p, { allowEmpty = false } = {}) {
  const glob = patterns => globSync(patterns, { cwd: p.root, absolute: true, ignore: p.exclude, dot: true, followSymbolicLinks: false }).map(normalize).sort()
  const kotlin = glob(p.include).filter(f => f.endsWith(".kt"))
  const scripts = p.config.typescript?.files ?? (p.tsconfig ? typeContext(p).scripts : glob(p.roots.map(dir =>
    (relative(p.root,dir) || ".") + (dir === p.root ? "/*.{mts,ts,js,mjs,tsx,jsx}" : "/**/*.{mts,ts,js,mjs,tsx,jsx}"))))
  if (!kotlin.length && !allowEmpty) throw new Error("No Kotlin sources for " + p.name + " matching " + p.include.join(", "))
  return { kotlin, scripts: [...new Set([...scripts.filter(file=>!isGenerated(p,file)), ...(p.api ? [p.api] : [])])] }
}

// Keep discovery out of setup, file watchers and diagnostics. In particular,
// a broken import must not prevent the dev server from starting or recovering.
export function importSources(p, options = {}) {
  const files = sources(p, {allowEmpty:true})
  const plugins = bindingPlugins(p)
  files.kotlin = kotlinInputs(p, files.kotlin, plugins, options.idea)
  if (!files.kotlin.length && !options.allowEmpty) throw Error("No Kotlin sources for " + p.name + " matching " + p.include.join(", "))
  discoverImports(p,files.kotlin,files.scripts,options,plugins)
  return files
}
