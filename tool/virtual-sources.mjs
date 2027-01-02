import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { extname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { globSync } from "tinyglobby"
import picomatch from "picomatch"
import { bindingPlugins } from "./bindings.mjs"

export const virtualPrefix = "virtual:kjs-source/"
const slash = file => file.split(sep).join("/")
const cache = p => join(p.cache, "virtual-sources", p.hmr ? "dev" : "build")

// A provider owns an extension within an environment. Only its host is a
// watch input. The .kt identity must be stable across edits and workers.
function virtualProviders(plugins) {
  const providers = new Map()
  for (const plugin of plugins) {
    const provider = plugin.virtualKotlin
    if (!provider) continue
    if (provider.version !== 1 || typeof provider.compile !== "function" ||
        !Array.isArray(provider.extensions) || !provider.extensions.length)
      throw Error("Invalid virtualKotlin provider: " + plugin.name)
    for (const ext of provider.extensions) {
      if (typeof ext !== "string" || !/^\.[a-zA-Z0-9_-]+$/.test(ext) || ext === ".kt")
        throw Error("Invalid virtual Kotlin extension: " + ext)
      if (providers.has(ext)) throw Error("Multiple virtual Kotlin providers for " + ext)
      providers.set(ext, provider)
    }
  }
  return providers
}

function compile(p, provider, file) {
  const path = slash(relative(p.root, file))
  const real = relative(realpathSync(p.root), realpathSync(file))
  if (isAbsolute(real) || real.startsWith(".."+sep) || real === "..")
    throw Error("Virtual Kotlin source outside project: "+file)
  const text = readFileSync(file, "utf8").replace(/\r\n?/g, "\n")
  const result = provider.compile({file, relativePath:path, text, root:p.root, environment:p.name})
  if (result == null) return
  const {file:name, kotlin, mappings = []} = result
  if (typeof name !== "string" || !/^[a-zA-Z_][\w-]*\.kt$/.test(name) ||
      typeof kotlin !== "string" || !kotlin.trim() || kotlin.includes("\r") || !Array.isArray(mappings))
    throw Error("Invalid virtual Kotlin source for " + path)
  let end = 0
  for (const {generated, original, length} of mappings) {
    if (![generated,original,length].every(Number.isSafeInteger) || generated < end ||
        original < 0 || length <= 0 || generated+length > kotlin.length || original+length > text.length)
      throw Error("Invalid virtual Kotlin mapping for " + path)
    end = generated + length
  }
  return {host:file, text, name, kotlin, mappings}
}

// Pure discovery: no .kt file is created by config evaluation, imports,
// fingerprinting or cache hits. Exclusions apply to both the host and its
// logical Kotlin path (e.g. src/Item.vue and src/Item.vue.kt).
export function virtualSources(p, plugins = bindingPlugins(p)) {
  const providers = virtualProviders(plugins)
  const sources = new Map()
  p.virtualSources = sources
  p.virtualProviders = providers
  if (!providers.size) return sources
  const matches = picomatch(p.include, {ignore:p.exclude, dot:true})
  const excluded = picomatch(p.exclude, {dot:true})
  p.acceptsVirtual = path => matches(path+".kt") && !excluded(path)
  const names = new Set()
  const patterns = [...providers.keys()].map(ext=>"**/*"+ext)
  for (const root of p.roots) {
    const prefix = relative(p.root,root)
    if (isAbsolute(prefix) || prefix.startsWith(".."+sep) || prefix === "..")
      throw Error("Virtual Kotlin root outside project: "+root)
    const files = globSync(patterns, {cwd:root,absolute:true,dot:true,followSymbolicLinks:false,
      ignore:["**/node_modules/**","**/.git/**","**/.kjs/**","**/.kjs-idea/**","**/dist/**"]})
    for (const file of files.map(normalize).sort()) {
      const path = slash(relative(p.root,file))
      if (!p.acceptsVirtual(path)) continue
      const entry = compile(p, providers.get(extname(file)), file)
      if (!entry) continue
      const key = entry.name.toLowerCase()
      if (names.has(key)) throw Error("Duplicate virtual Kotlin source: " + entry.name)
      names.add(key)
      sources.set(join(cache(p), entry.name), entry)
    }
  }
  return sources
}

// The host plugin handles markup-only changes. Only enqueue a Kotlin build
// if a unit appeared, disappeared or its Kotlin text actually changed.
export function virtualChange(p, file) {
  const provider = p.virtualProviders?.get(extname(file))
  if (!provider || !p.acceptsVirtual(slash(relative(p.root,file)))) return false
  const host = normalize(file)
  const previous = [...p.virtualSources.values()].find(unit=>unit.host===host)
  try {
    const next = existsSync(host) ? compile(p,provider,host) : undefined
    return next?.name !== previous?.name || next?.kotlin !== previous?.kotlin
  } catch {
    // Rebuild through the normal diagnostic and recovery path.
    return true
  }
}

export function virtualPath(p, name) {
  if (!p.virtualSources?.size) return
  const path = join(cache(p),name)
  if (p.virtualSources.get(path)?.name === name) return path
}

export const kotlinText = (p, path) => p.virtualSources?.get(path)?.kotlin ?? readFileSync(path,"utf8")

export function kotlinInputs(p, files, plugins, idea = false) {
  const legacy = plugins.filter(plugin=>plugin.virtualKotlin?.isLegacySource)
  const physical = !legacy.length ? files : files.filter(file=>{
    const relativePath = slash(relative(p.root,file))
    return !legacy.some(plugin=>plugin.virtualKotlin.isLegacySource({file,relativePath}) === true)
  })
  if (idea) return physical
  return [...physical, ...virtualSources(p,plugins).keys()]
}

// KSP and the JVM compiler still require real paths. Materialize just before
// those tools run, in a private environment-specific cache, never in src.
// Discovery never reads this directory, including after a rename/deletion.
export function materializeVirtualSources(p) {
  if (!p.virtualSources?.size) return
  const dir = cache(p)
  let parent = p.root
  for (const part of relative(p.root,dir).split(sep)) {
    parent = join(parent,part)
    if (!existsSync(parent)) mkdirSync(parent, {recursive:true})
    if (!lstatSync(parent).isDirectory()) throw Error("Invalid compiler cache directory: "+parent)
  }
  for (const [file, {kotlin}] of p.virtualSources) {
    const stat = lstatSync(file,{throwIfNoEntry:false})
    if (stat && !stat.isFile()) throw Error("Invalid virtual Kotlin cache file: "+file)
    if (stat && readFileSync(file,"utf8") === kotlin) continue
    const temp = join(dir, randomUUID()+".tmp")
    writeFileSync(temp,kotlin,{flag:"wx"})
    try { renameSync(temp,file) }
    finally { rmSync(temp,{force:true}) }
  }
}

function position(unit, line, column, end = false) {
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) return
  let offset = 0
  for (let i = 1; i < line; i++) {
    offset = unit.kotlin.indexOf("\n", offset) + 1
    if (!offset) return
  }
  offset += column - 1
  const part = unit.mappings.find(m=>offset >= m.generated && offset < m.generated+m.length+(end ? 1 : 0))
  if (!part) return
  const start = unit.text.slice(0,part.original + offset - part.generated)
  return {line:start.split("\n").length, column:start.length - start.lastIndexOf("\n")}
}

// Compiler workers report absolute paths, paths relative to the project or
// paths relative to their working directory. Only map this build's units.
export function mapVirtualError(p, error) {
  if (!p.virtualSources?.size || !error?.message) return error
  function lookup(path) {
    const file = path.startsWith("file:") ? fileURLToPath(path) : path
    return p.virtualSources.get(resolve(p.root,file)) ?? p.virtualSources.get(resolve(file))
  }
  const info = error.location
  if (info?.file) {
    const unit = lookup(info.file)
    const start = unit && position(unit, info.line, info.column)
    if (start) {
      const end = position(unit, info.endLine, info.endColumn, true)
      error.location = {file:unit.host,...start,endLine:end?.line,endColumn:end?.column,message:info.message}
    } else if (unit) error.location = undefined
  }
  error.message = error.message.replace(/^(.+?\.kt):(\d+):(\d+)(:?[ \t]+(?:error:[ \t]+)?)([^\n]*)$/gm,
    (whole, path, line, column, delimiter, message) => {
      const unit = lookup(path)
      if (!unit) return whole
      const at = position(unit, +line, +column)
      const host = slash(relative(p.root,unit.host))
      if (!at) return host + " (generated Kotlin)" + delimiter + message
      error.location ??= {file:unit.host,...at,message}
      return host + ":" + at.line + ":" + at.column + delimiter + message
    })
  return error
}
