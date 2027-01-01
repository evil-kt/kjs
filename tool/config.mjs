import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs"
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from "node:path"
import { inspectLibrary, locate, uniqueLibraries } from "../lib/packages.js"
import Ajv from "ajv"

const builtins = resolve(import.meta.dirname, "../platforms")
export const readJSON = file => {
  try { return JSON.parse(readFileSync(file, "utf8")) }
  catch (error) { throw new Error(`${file}: ${error.message}`, { cause: error }) }
}
const validators = new Map()
export function validate(type, value, path) {
  if (!validators.has(type)) {
    const schema = readJSON(resolve(import.meta.dirname, "../schemas/" + type + ".schema.json"))
    validators.set(type, new Ajv({ allErrors: true, strictRequired: false }).compile(schema))
  }
  const check = validators.get(type)
  if (!check(value)) {
    const removed = check.errors.find(e=>e.params.additionalProperty==="stdlib" && e.instancePath.endsWith("/output"))
    if (removed) throw Error(path+removed.instancePath+": output.stdlib has been removed. Delete this option. ESM uses @evil-kt/stdlib automatically.")
    const errors = check.errors.filter(e => !["oneOf", "anyOf"].includes(e.keyword))
    const error = errors.find(e => e.keyword === "additionalProperties") ?? errors.find(e => e.instancePath) ?? errors[0]
    if (error.keyword === "additionalProperties") {
      const field = error.params.additionalProperty
      throw new Error(`${path}${error.instancePath}/${field}: unknown configuration field ${field} (additional properties are not allowed)`)
    }
    throw new Error(`${path}${error.instancePath} ${error.message} ${error.params.additionalProperty ?? error.params.missingProperty ?? ""}`.trim())
  }
}
export function record(value, key) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Expected object at ${key}`)
  return value
}
export function strings(value, key, single = false) {
  if (value === undefined) return []
  const list = single && typeof value === "string" ? [value] : value
  if (!Array.isArray(list) || list.some(v => typeof v !== "string" || !v.trim())) {
    throw new Error(`Expected ${single ? "string or " : ""}string[] at ${key}`)
  }
  return [...new Set(list)]
}
export function enumValue(name, value, choices) {
  if (!choices.includes(value)) throw new Error(`Invalid ${name} '${value}', expected ${choices.join(" / ")}`)
  return value
}
export function projectRoot(start = ".") {
  let dir = resolve(start)
  if (existsSync(dir) && statSync(dir).isFile()) dir = dirname(dir)
  if (existsSync(dir)) dir = realpathSync(dir)
  for (;;) {
    if (existsSync(join(dir, "kotlin.json")) || existsSync(join(dir, "package.json"))) return dir
    if (dir === dirname(dir)) throw new Error("No kotlin.json or package.json above " + start)
    dir = dirname(dir)
  }
}

const nested = ["compilerOptions", "typescript", "output", "bindings"]
function merge(base, own) {
  const result = { ...base, ...own }
  for (const key of nested) if (own[key] !== undefined) {
    result[key] = { ...base[key], ...record(own[key], key) }
  }
  return result
}

// Normalize paths before merging so inherited patterns stay relative to their author.
export function readEnvironment(file, raw, root, trace) {
  const inputs = new Set()
  const active = new Set()
  function load(path, data) {
    const abs = realpathSync(path)
    if (active.has(abs)) throw new Error("Circular environment extends: " + [...active, abs].join(" -> "))
    active.add(abs)
    inputs.add(abs)
    const dir = dirname(abs)
    const env = { ...record(data ?? readJSON(abs), path) }
    if (!data) validate("kotlin", env, path)
    let merged = {}
    for (const base of strings(env.extends, "extends", true)) merged = merge(merged, load(resolve(dir, base)))
    if (trace) for (const key of Object.keys(env)) {
      // Record just the origins, never option values or plugin credentials.
      const fields = nested.includes(key) ? Object.keys(env[key]).map(k=>key+"."+k) : [key]
      for (const field of fields) (trace.settings[field] ??= []).push(abs)
    }
    for (const key of ["include", "exclude"]) if (env[key] !== undefined) {
      env[key] = strings(env[key], key).map(s => relative(root, resolve(dir, s)).split(sep).join("/"))
    }
    if (env.localKlibs !== undefined) env.localKlibs = strings(env.localKlibs,"localKlibs").map(v=>resolve(dir,v))
    if (env.java !== undefined) env.java = resolve(dir,env.java)
    if (env.platform !== undefined) {
      env.platform = strings(env.platform, "platform", true).map(v => v.startsWith(".") ? resolve(dir, v) : v)
    }
    if (env.api !== undefined) env.api = resolve(dir, env.api)
    for (const [key, prop] of [["typescript", "config"], ["typescript", "api"], ["output", "dir"]]) {
      if (env[key]?.[prop] !== undefined) env[key] = { ...env[key], [prop]: resolve(dir, env[key][prop]) }
    }
    for (const [key, prop] of [["typescript", "types"], ["typescript", "files"]]) {
      if (env[key]?.[prop] !== undefined) env[key] = { ...env[key], [prop]: strings(env[key][prop], prop)
        .map(v => v.startsWith(".") || prop === "files" ? resolve(dir, v) : v) }
    }
    active.delete(abs)
    return merge(merged, env)
  }
  return { env: load(file, raw), inputs: [...inputs] }
}

const builtInNames = new Set(["browser", "dom", "es", "kotlin", "node", "bun"])
function packageFile(owner, dir, ref) {
  const file = realpathSync(resolve(dir, ref))
  if (owner.boundary && !file.startsWith(owner.boundary + sep)) throw new Error("Platform path escapes package: " + file)
  return file
}

// A local KMP build contributes only JS archives. Do not scan its parent
// package for processors, compiler plugins or JavaScript entry points.
export function localKlibs(inputs) {
  const paths=new Set(), libraries=[]
  for (const input of inputs ?? []) {
    let source
    try { source=realpathSync(input) }
    catch (error) { throw Error("localKlibs: "+input+" ("+error.message+")") }
    paths.add(input)
    paths.add(source)
    const entries=statSync(source).isDirectory() ?
      readdirSync(source,{withFileTypes:true})
        .filter(e=>(e.isFile()||e.isSymbolicLink()) && e.name.endsWith(".klib"))
        .map(e=>join(source,e.name)).sort() : [source]
    if(!entries.length)throw Error("localKlibs: no packaged Kotlin/JS .klib files in "+input)
    for(const entry of entries){
      if(!entry.endsWith(".klib")||!statSync(entry).isFile())
        throw Error("localKlibs: expected a packaged Kotlin/JS .klib file: "+entry)
      const path=realpathSync(entry)
      paths.add(entry)
      paths.add(path)
      try { libraries.push(inspectLibrary(path)) }
      catch(error){ throw Error("localKlibs: "+entry+" ("+error.message+")") }
    }
  }
  return {paths:[...paths],libraries:uniqueLibraries(libraries)}
}

// A platform can contribute declarations and libraries, never executable plugins.
export function resolvePlatforms(root, pkg, names, trace) {
  const sources = new Set(), visiting = new Set(), complete = new Set()
  const capabilities = new Set(), libs = new Set(), types = new Set(), globals = new Set()
  const modules = [], libraries = [], defaults = {}
  const origins = new Map(), defaultFiles = new Map(), notes = []
  const app = { dir: root, pkg }
  function visitAll(refs, owner, dir, origin) {
    if (refs.includes("none") && refs.length !== 1)
      throw Error("Do not combine platform none with another platform in " + origin)
    for (const ref of refs) visit(ref, owner, dir)
  }
  function visit(ref, owner, dir) {
    if (ref === "none") return
    const via = trace && ([...visiting].at(-1) ?? trace.settings.platform?.at(-1))
    let file
    if (ref === "web") ref = "browser"
    if (builtInNames.has(ref)) {
      file = join(builtins, ref + ".json")
    } else if (ref.startsWith(".") || isAbsolute(ref)) {
      file = packageFile(owner, dir, ref)
    } else {
      const [id, key = "default", extra] = ref.split("#")
      if (!key || extra !== undefined) throw new Error("Invalid platform reference " + ref)
      if (id) {
        const deps = { ...owner.pkg.dependencies, ...owner.pkg.optionalDependencies, ...owner.pkg.peerDependencies,
          ...(owner === app ? owner.pkg.devDependencies : {}) }
        if (!Object.hasOwn(deps, id)) throw new Error("Declare platform package " + id + " in " + owner.dir + "/package.json")
        const target = locate(owner.dir, id)
        if (!target) throw new Error("Missing npm platform " + id)
        const manifest = join(target, "package.json")
        sources.add(manifest)
        owner = { dir: target, pkg: readJSON(manifest), boundary: target }
      }
      const platforms = owner.pkg.kjs?.platforms
      const relativePath = platforms && Object.hasOwn(platforms, key) ? platforms[key] : undefined
      if (typeof relativePath !== "string") throw new Error("Unknown platform " + ref + " in " + owner.dir)
      file = packageFile(owner, owner.dir, relativePath)
    }
    if (visiting.has(file)) throw new Error("Circular platform extends: " + [...visiting, file].join(" -> "))
    if (complete.has(file)) {
      // Shared ancestors are expected in compositions such as browser + node.
      if (!visiting.size) notes.push("Platform already included: " + ref + " (" + file + ")")
      return
    }
    visiting.add(file)
    sources.add(file)
    const platform = record(readJSON(file), file)
    validate("platform", platform, file)
    dir = dirname(file)
    visitAll(strings(platform.extends, "platform.extends", true), owner, dir, file)
    const name = platform.name ?? basename(file, ".json")
    if (typeof name !== "string" || !name.trim() || name === "none" || name === "web" || (builtInNames.has(name) && file !== join(builtins, name + ".json"))) {
      throw new Error("Invalid or reserved platform name '" + name + "' in " + file)
    }
    if (origins.has(name)) throw Error("Conflicting platform '" + name + "' in " + origins.get(name) + " and " + file)
    origins.set(name,file)
    const details = trace && { name, ref, file, via, lib:platform.lib ?? [], types:[], libraries:[],
      globals:platform.bindings?.globals ?? [], modules:platform.bindings?.modules ?? [],
      defaults:Object.keys(platform.compilerOptions ?? {}) }
    if (details) trace.platforms.push(details)
    capabilities.add(name)
    for (const v of strings(platform.libraries, "platform.libraries")) {
      const path = packageFile(owner, dir, v)
      if (!path.endsWith(".klib")) throw new Error("Expected .klib: " + path)
      const lib=inspectLibrary(path)
      libraries.push(lib)
      details?.libraries.push({path,module:lib.module})
      sources.add(path)
    }
    for (const item of strings(platform.lib, "platform.lib")) libs.add(item)
    for (const item of strings(platform.types, "platform.types")) {
      const path = item.startsWith(".") || item.endsWith(".ts") || item.endsWith(".mts") ? packageFile(owner, dir, item) : item
      if (path !== item) sources.add(path)
      types.add(path)
      details?.types.push(path)
    }
    for (const v of strings(platform.bindings?.globals, "bindings.globals")) globals.add(v)
    modules.push(...strings(platform.bindings?.modules, "bindings.modules"))
    for (const [key,value] of Object.entries(platform.compilerOptions ?? {})) {
      if (defaultFiles.has(key) && JSON.stringify(defaults[key])!==JSON.stringify(value))
        notes.push("compilerOptions."+key+" from "+file+" overrides "+defaultFiles.get(key))
      defaultFiles.set(key,file)
      defaults[key]=value
    }
    if (platform.ksp || platform.compilerPlugins) throw new Error("Platforms cannot enable JVM plugins: " + file)
    visiting.delete(file)
    complete.add(file)
  }
  visitAll(names,app,root,join(root,"kotlin.json"))
  return { names: [...capabilities], sources: [...sources], libraries: uniqueLibraries(libraries), defaults,
    lib: [...libs], types: [...types], globals: [...globals], modules: [...new Set(modules)], notes }
}
