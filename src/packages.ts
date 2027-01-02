import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { basename, delimiter, dirname, join, relative, sep } from "node:path"
import { unzipSync, zipSync } from "fflate"
import { validateVersions, versions } from "./toolchain.js"

interface PackageJson {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
  kjs?: { trustedPlugins?: string[] }
}

export interface HmrAdapter {
  runtime: "vue"
  annotation: string
  literalPackage: string
  bodyProperty: string
  bodyFactory: string
  definitionType: string
  definitionProperty: string
  value: string
}

export interface Artifact {
  path: string
  sha256: string
  module?: string
  providers: string[]
}

interface KotlinPackage {
  name: string
  version: string
  manifest: string
  trustedPlugins?: boolean
  libraries: Artifact[]
  processors: Artifact[]
  compilerPlugins: Artifact[]
  plugins?: string[]
  hmr?: HmrAdapter
}

const processor = "META-INF/services/com.google.devtools.ksp.processing.SymbolProcessorProvider"
const registrar = "META-INF/services/org.jetbrains.kotlin.compiler.plugin.CompilerPluginRegistrar"
const manifest = "default/manifest"
export const projectionEntry = "default/resources/kjs/projections.json"
export const projectionLimit = 4 * 1024 * 1024
const cache = new Map<string, { stamp: string, sha256: string, texts: Map<string, string> }>()

// Inspect only the declarations. Never load the npm entry point or run a JVM to discover a package.
function metadata(file: string) {
  const { ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true })
  const stamp = [ino, size, mtimeNs, ctimeNs].join(":")
  const hit = cache.get(file)
  // Windows 上等长原地改写后，mtime 和 ctime 都可能与上次相同。
  if (process.platform !== "win32" && hit?.stamp === stamp) return hit
  const bytes = readFileSync(file)
  const sha256 = createHash("sha256").update(bytes).digest("hex")
  if (hit?.sha256 === sha256) {
    hit.stamp = stamp
    return hit
  }
  const texts = new Map<string, string>()
  const wanted = new Set(file.endsWith(".klib") ? [manifest, projectionEntry] : [processor, registrar])
  const entries = unzipSync(bytes, { filter: entry => {
    if (!wanted.delete(entry.name)) return false
    const limit = entry.name === projectionEntry ? projectionLimit : 1024 * 1024
    if (entry.originalSize > limit) throw new Error("Oversized metadata in " + file)
    return true
  } })
  for (const [key, data] of Object.entries(entries)) texts.set(key, Buffer.from(data).toString())
  const expected = /^kjs_projection_sha256=(.*)$/m.exec(texts.get(manifest) ?? "")?.[1]
  const index = texts.get(projectionEntry)
  if (expected !== undefined || index !== undefined) {
    if (!index) throw new Error("Missing kjs projection index in " + file)
    if (createHash("sha256").update(index).digest("hex") !== expected) {
      throw new Error("KLIB projection checksum mismatch in " + file)
    }
  }
  const result = { stamp, sha256, texts }
  cache.set(file, result)
  return result
}

export function libraryProjection(path: string) {
  return metadata(path).texts.get(projectionEntry)
}

export function libraryRuntime(path: string) {
  const data = metadata(path).texts.get(manifest) ?? ""
  return { klibAbi:/^abi_version=(.+)$/m.exec(data)?.[1], abi: /^kjs_stdlib_abi=(.+)$/m.exec(data)?.[1], source: /^kjs_stdlib_source=(.+)$/m.exec(data)?.[1],
    usesRuntime: /^kjs_runtime=dev\.kjs\.runtime$/m.test(data) }
}

export function requireRuntime(path: string, abi: string, usesRuntime=false) {
  const entries = unzipSync(readFileSync(path))
  const text = Buffer.from(entries[manifest]).toString().trimEnd()
  entries[manifest] = Buffer.from(text + "\nkjs_stdlib_abi=" + abi + "\n" +
    (usesRuntime ? "kjs_runtime=dev.kjs.runtime\n" : ""))
  writeFileSync(path,zipSync(entries,{mtime:new Date(2000,0,1)}))
}

const oldCollectionUses = new Map<string,string[]>()
const changedBases = [
  ["ArrayList","AbstractMutableList"],["ArrayList","AbstractList"],
  ["HashMap","AbstractMutableMap"],["HashMap","AbstractMap"],
  ["HashSet","AbstractMutableSet"],["HashSet","AbstractMutableCollection"],
  ["HashSet","AbstractCollection"]
]
// Legacy KLIBs have no kjs ABI marker. Look for both names in one source
// file rather than rejecting an entire collection library. This is a warning
// only: two independent uses in the same file can also satisfy the check.
export function legacyCollectionHierarchies(lib: Artifact) {
  const hit = oldCollectionUses.get(lib.sha256)
  if (hit !== undefined) return hit
  const strings = "default/ir/strings.knt"
  const raw = unzipSync(readFileSync(lib.path),{filter:e=>e.name===strings && e.originalSize<=32*1024*1024})[strings]
  const risks = new Set<string>()
  if (raw && raw.length>=4) {
    const bytes = Buffer.from(raw.buffer,raw.byteOffset,raw.length)
    // The outer IR table has one big-endian length per file. Only scan
    // the in-memory strings, never open a source path from the archive.
    const count = bytes.readUInt32BE()
    let start = 4+count*4
    for (let i=0; i<count && start<=bytes.length; i++) {
      const end = start+bytes.readUInt32BE(4+i*4)
      const file = bytes.subarray(start,end)
      if (file.includes("collections")) for (const [type,base] of changedBases)
        if (file.includes(type) && file.includes(base)) risks.add(type+" extends "+base)
      start = end
    }
  }
  const result = [...risks]
  oldCollectionUses.set(lib.sha256,result)
  return result
}

function files(root: string, paths: string[], ext: string) {
  if (!Array.isArray(paths)) throw new Error("Expected an array of paths in " + root)
  const result = new Set<string>()
  function checked(path: string) {
    const real = realpathSync(path)
    if (!real.startsWith(root + sep) || real.includes(delimiter)) throw new Error("Invalid package path " + path)
    return real
  }
  for (const path of paths) {
    if (typeof path !== "string" || !path.startsWith("./") || path.includes("\\") || path.split("/").includes("..")) {
      throw new Error("Expected a package-relative path in " + root)
    }
    const target = checked(join(root, path))
    const found = statSync(target).isDirectory()
      ? readdirSync(target).filter(f => f.endsWith(ext)).sort().map(f => checked(join(target, f))) : [target]
    if (!found.length) throw new Error("No " + ext + " in " + target)
    for (const f of found) {
      if (!f.endsWith(ext) || !statSync(f).isFile()) throw new Error("Expected " + ext + " file at " + f)
      result.add(f)
    }
  }
  return [...result]
}

function adapter(hmr: HmrAdapter, name: string) {
  if (hmr?.runtime !== "vue") throw new Error("Unsupported HMR runtime in " + name)
  const keys = ["bodyProperty", "bodyFactory", "definitionType", "definitionProperty", "value"] as const
  if (![hmr.annotation, hmr.literalPackage].every(v => typeof v === "string" && /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(v))
      || !keys.every(k => typeof hmr[k] === "string" && /^[A-Za-z_]\w*$/.test(hmr[k]))) {
    throw new Error("Invalid HMR identifiers in " + name)
  }
  return hmr
}

// Resolve the installed package itself, even when "exports" hides its package.json.
// Walking upwards from each real path handles hoisting, workspaces and nested versions.
export function locate(from: string, name: string) {
  if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw new Error("Invalid npm dependency name " + name)
  for (let dir = existsSync(from) ? realpathSync(from) : from; ; dir = dirname(dir)) {
    if (basename(dir)==="node_modules") continue
    const path = join(dir, "node_modules", name)
    if (existsSync(join(path, "package.json"))) return realpathSync(path)
    if (dirname(dir) === dir) return
  }
}

export interface Selection {
  platforms: string[]
  kotlin?: string
  dependencies?: string[]
  ksp?: string[]
  compilerPlugins?: string[]
  plugins?: string[]
  trustedPlugins?: string[]
}

export function inspectLibrary(path: string): Artifact {
  const { texts, sha256 } = metadata(path)
  const text = texts.get(manifest) ?? ""
  const module = /^unique_name=(.+)$/m.exec(text)?.[1].trim().replaceAll("\\:", ":")
  if (!module || !/^builtins_platform=JS$/m.test(text)) throw new Error("Expected a Kotlin/JS KLIB in " + path)
  return { path, sha256, module, providers: [] }
}

export function uniqueLibraries(items: Artifact[]) {
  const modules = new Map<string, Artifact>()
  for (const lib of items) {
    const previous = modules.get(lib.module!)
    if (previous && previous.sha256 !== lib.sha256) {
      throw new Error(`Conflicting KLIB ${lib.module} in ${previous.path} and ${lib.path}`)
    }
    if (!previous) modules.set(lib.module!, lib)
  }
  return [...modules.values()]
}

type ExplainPackage = (item: {
  name:string, from:string, via:string[], manifest?:string, version?:string,
  missingPlatforms?:string[], roles:Record<string,string>
}) => void

function discover(root: string, project: PackageJson, selection?: Selection, explain?: ExplainPackage) {
  const trusted = selection ? selection.trustedPlugins : (project.kjs?.trustedPlugins ?? [])
  if (trusted !== undefined && (!Array.isArray(trusted) || trusted.some(v => typeof v !== "string"))) throw new Error("Expected kjs.trustedPlugins to be an array of package names")
  const requested = { libraries: selection?.dependencies, processors: selection?.ksp, compilerPlugins: selection?.compilerPlugins,
    plugins:selection?.plugins }
  const roles = ["libraries", "processors", "compilerPlugins","plugins"] as const
  const missing = { libraries: new Set(requested.libraries), processors: new Set(requested.processors),
    compilerPlugins: new Set(requested.compilerPlugins), plugins:new Set(requested.plugins) }
  const seen = new Map<string,string | undefined>([[realpathSync(root),undefined]])
  const packages: KotlinPackage[] = []
  const modules = new Map<string, {lib:Artifact, owner:string}>()
  const services = new Map<string,{hash:string,owner:string,path:string}>()
  const classpaths = { processors: new Set<string>(), compilerPlugins: new Set<string>() }
  let hmr: HmrAdapter | undefined

  function visit(from: string, parent: PackageJson, app = false, via:string[] = []) {
    const deps = { ...parent.dependencies, ...parent.optionalDependencies, ...(app ? parent.devDependencies : parent.peerDependencies) }
    for (const name of Object.keys(deps).sort()) {
      const dir = locate(from, name)
      if (!dir) {
        if (parent.optionalDependencies?.[name] || parent.peerDependenciesMeta?.[name]?.optional) {
          explain?.({name,from,via,roles:{package:"optional-missing"}})
          continue
        }
        throw new Error(`Missing npm dependency ${name} from ${from}. Run npm install.`)
      }
      if (seen.has(dir)) {
        explain?.({name,from,via,version:seen.get(dir),manifest:join(dir,"package.json"),roles:{package:"already-visited"}})
        continue
      }
      const path = join(dir, "package.json")
      const pkg = JSON.parse(readFileSync(path, "utf8"))
      seen.set(dir,pkg.version)
      const owner=name+"@"+pkg.version
      const spec = pkg.kjs
      const enabled = (role: typeof roles[number]) => requested[role]?.includes(name) ?? true
      if (spec?.format === undefined) {
        explain?.({name,from,via,manifest:path,version:pkg.version,
          roles:{typescript:enabled("libraries")?"available":"excluded"}})
        // Ordinary JS packages can also provide explicitly requested TS bindings.
        missing.libraries.delete(name)
        continue
      }
      const report = (missingPlatforms:string[]=[]) => {
        if (!explain) return
        const decisions:Record<string,string> = {}
        for (const role of roles) {
          if (!spec[role]?.length) continue
          const key = role==="libraries" ? "dependencies" : role==="processors" ? "ksp" : role
          decisions[key] = missingPlatforms.length ? "missing-platform" : !enabled(role) ? "excluded" :
            role!=="libraries" && trusted && !trusted.includes(name) ? "untrusted" :
            requested[role] ? "selected" : "discovered"
        }
        explain({name,version:pkg.version,from,via,manifest:path,roles:decisions,missingPlatforms})
      }
      if (selection && spec.requires !== undefined) {
        if (!Array.isArray(spec.requires) || spec.requires.some((v: unknown) => typeof v !== "string")) {
          throw new Error("Invalid kjs.requires in " + path)
        }
        const needs = spec.requires.filter((v: string) => !selection.platforms.includes(v))
        if (needs.length) {
          report(needs)
          if (roles.some(k => requested[k]?.includes(name))) throw new Error(`${name} requires platform ${needs.join(", ")}`)
          continue
        }
      }
      report()
      if (!roles.some(k => enabled(k) && spec[k]?.length)) {
        visit(dir, pkg, false, explain ? [...via,name] : via)
        continue
      }
      if (spec.format !== 1 || pkg.name !== name) throw new Error("Unsupported kjs package format or alias in " + path)
      try { validateVersions(spec, selection?.kotlin ?? versions.kotlin) }
      catch (error) {
        throw Error(`${name}@${pkg.version}: ${(error as Error).message} Install a matching package or change compilerOptions.version.`)
      }
      const remaining = new Set(Object.keys(spec.integrity ?? {}))
      const inspect = (file: string) => {
        const data = metadata(file)
        const key = relative(dir, file).split(sep).join("/")
        if (spec.integrity !== undefined && spec.integrity?.[key] !== data.sha256) {
          throw new Error("SHA-256 mismatch for " + file)
        }
        remaining.delete(key)
        return data
      }
      const entry: KotlinPackage = { name, version: pkg.version, manifest: path, libraries: [], processors: [], compilerPlugins: [] }
      if (enabled("plugins") && spec.plugins !== undefined) {
        const paths = files(dir,spec.plugins,".mjs")
        if (paths.length) {
          entry.plugins = paths
          entry.trustedPlugins = trusted?.includes(name) ?? true
          missing.plugins.delete(name)
          for (const file of paths) {
            const key = relative(dir,file).split(sep).join("/")
            if (spec.integrity !== undefined && spec.integrity?.[key] !== createHash("sha256").update(readFileSync(file)).digest("hex"))
              throw new Error("SHA-256 mismatch for "+file)
            remaining.delete(key)
          }
        }
      }
      for (const file of files(dir, enabled("libraries") ? spec.libraries ?? [] : [], ".klib")) {
        inspect(file)
        const lib = inspectLibrary(file)
        const module = lib.module!
        missing.libraries.delete(name)
        const previous = modules.get(module)
        if (previous && previous.lib.sha256 !== lib.sha256)
          throw new Error(`Conflicting KLIB ${module} in ${previous.owner} (${previous.lib.path}) and ${owner} (${file})`)
        if (previous) continue
        modules.set(module, {lib,owner})
        entry.libraries.push(lib)
      }
      for (const role of ["processors", "compilerPlugins"] as const) {
        if (!enabled(role)) continue
        const jars = files(dir, spec[role] ?? [], ".jar")
        if (!jars.length) continue
        missing[role].delete(name)
        entry.trustedPlugins = trusted?.includes(name) ?? true
        const service = role === "processors" ? processor : registrar
        let found = false
        for (const file of jars) {
          const { texts, sha256 } = inspect(file)
          const providers = (texts.get(service) ?? "").split("\n").map(line => line.split("#")[0].trim()).filter(Boolean)
          if (providers.length) found = true
          if (classpaths[role].has(sha256)) continue
          for (const id of providers) {
            const key = role+":"+id
            const previous=services.get(key)
            if (previous && previous.hash!==sha256)
              throw Error(`Conflicting ${role} provider ${id} in ${previous.owner} (${previous.path}) and ${owner} (${file})`)
            services.set(key,{hash:sha256,owner,path:file})
          }
          classpaths[role].add(sha256)
          entry[role].push({ path: file, sha256, providers })
        }
        if (!found) throw new Error(`No ${service} in ${name} kjs.${role}`)
        entry[role].sort((a, b) => Number(!a.providers.length) - Number(!b.providers.length))
      }
      if (remaining.size && roles.every(enabled)) throw new Error(`Missing declared artifacts in ${name}: ${[...remaining].join(", ")}`)
      if (spec.hmr !== undefined && enabled("processors") && enabled("libraries") && enabled("compilerPlugins")) {
        if (!entry.processors.length || hmr) throw new Error("Expected a single KSP provider of component HMR in " + path)
        entry.hmr = hmr = adapter(spec.hmr, name)
      }
      packages.push(entry)
      visit(dir, pkg, false, explain ? [...via,name] : via)
    }
  }
  visit(realpathSync(root), project, true)
  for (const role of roles) {
    if (missing[role].size) throw new Error(`Missing ${role} in npm dependencies: ${[...missing[role]].join(", ")}`)
  }
  return packages
}

// A read-only report can be requested before authorizing a plugin. Build and IDE
// imports must use the checked resolver, including for transitive providers.
export function inspectKotlinPackages(root: string) {
  return discover(root, JSON.parse(readFileSync(join(root, "package.json"), "utf8")))
}

export function resolveKotlinPackages(root: string, project: PackageJson, selection?: Selection, inspect = false,
    explain?: ExplainPackage) {
  const packages = discover(root, project, selection, explain)
  const blocked = packages.filter(pkg => pkg.trustedPlugins === false).map(pkg => {
    const roles = [pkg.processors.length && "ksp", pkg.compilerPlugins.length && "compilerPlugins",
      pkg.plugins?.length && "plugins"].filter(Boolean)
    return pkg.name+" ("+roles.join(", ")+")"
  })
  if (!inspect && blocked.length) {
    const key = selection ? "kotlin.json trustedPlugins" : "package.json kjs.trustedPlugins"
    throw new Error(`Review ${blocked.join(", ")} with kjs deps before adding to ${key} to execute plugins`)
  }
  return packages
}

export type KotlinPackages = ReturnType<typeof resolveKotlinPackages>

// npm may install an identical version at two physical URLs. Even byte
// identical ESM modules then have distinct constructors and singleton state.
function runtimeImporters(dir:string, pkg:Record<string,unknown>) {
  const importers = new Set<string>()
  function add(entry:unknown) {
    if (typeof entry === "string" && /\.[cm]?js$/.test(entry) && !entry.split(/[\\/]/).includes("..")) {
      const path=join(dir,entry)
      if (existsSync(path)) importers.add(dirname(realpathSync(path)))
    } else if (entry && typeof entry==="object") {
      for (const [key,target] of Object.entries(entry)) if (key!=="types" && key!=="require") add(target)
    }
  }
  add(pkg.exports)
  add(pkg.module)
  add(pkg.main ?? "./index.js")
  return importers
}

export function verifyRuntimeGraph(runtime: {name:string, version:string, manifest:string} | undefined, packages:KotlinPackages,
    ensureVisible?:(dir:string)=>void) {
  if (!runtime) return
  for (const pkg of packages) {
    const manifest=JSON.parse(readFileSync(pkg.manifest,"utf8"))
    const owner=runtime.name
    const pin=manifest.peerDependencies?.[owner]
    if (!pin && !manifest.dependencies?.[owner]) continue
    const source=dirname(pkg.manifest)
    const importers=runtimeImporters(source,manifest)
    if (!importers.size && manifest.peerDependenciesMeta?.[owner]?.optional) continue
    if (!importers.size) importers.add(source)
    if (!pin || pin===runtime.version) ensureVisible?.(source)
    for (const importer of importers) {
      const dir=locate(importer,owner)
      const file=dir && join(dir,"package.json")
      const version=file && JSON.parse(readFileSync(file,"utf8")).version
      if (!file || realpathSync(file)!==realpathSync(runtime.manifest) || (pin && pin!==runtime.version)) {
        throw Error("Shared runtime conflict in "+pkg.name+"@"+pkg.version+" from "+importer+": "+
          runtime.name+"@"+runtime.version+" ("+realpathSync(runtime.manifest)+") vs "+
          (version ?? "missing")+" ("+(file ?? pkg.manifest)+")"+(pin?" peer "+pin:"")+
          ". Install a single matching runtime and deduplicate the dependency tree.")
      }
    }
  }
}
