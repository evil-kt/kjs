import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { isAbsolute, join, relative, sep, dirname } from "node:path"
import ts from "typescript"
import { locate, inspectLibrary } from "../lib/packages.js"
import { nativeAbi, nativeKey, nativeVersion } from "../lib/native-stdlib.js"

const read = file => readFileSync(file, "utf8")
const digest = data => createHash("sha256").update(data).digest("hex")
export const splitStdlib = "kotlin-kotlin-stdlib.mjs"
const hashes = new Map()
function fileHash(file) {
  const {ino,size,mtimeNs,ctimeNs} = statSync(file,{bigint:true})
  const stamp = [ino,size,mtimeNs,ctimeNs].join(":")
  const hit = hashes.get(file)
  if (hit?.stamp === stamp) return hit.hash
  const hash = digest(readFileSync(file))
  hashes.set(file,{stamp,hash})
  return hash
}

// Shared runtime selection is explicit. Merely installing a dual package
// must not change which standard library a Kotlin-only client links.
export function resolveStdlib(root, pkg, name, compiler, kind, platforms) {
  if (!platforms.includes("kotlin") || !["library","application"].includes(kind) || compiler.moduleKind !== "es")
    throw Error("output.stdlib requires a Kotlin/JS ESM library or application")
  if (compiler.freeCompilerArgs?.some(arg=>arg!=="-Xir-per-file" && /^-Xir-(?:dce|minimized-member-names|per-file|per-module)(?:=|$)/.test(arg)))
    throw Error("output.stdlib manages module splitting and cannot use whole-program Kotlin DCE or name minimization")
  if (!pkg.dependencies?.[name] && !pkg.peerDependencies?.[name])
    throw Error("Declare "+name+" in dependencies or peerDependencies before using output.stdlib")
  const dir = locate(root,name)
  if (!dir) throw Error("Missing shared stdlib "+name+". Run npm install.")
  const manifest = join(dir,"package.json")
  const text = read(manifest)
  const {name:installed, version, kjsStdlib:spec, exports:entries} = JSON.parse(text)
  if (installed !== name || !version || spec?.format !== 1 || spec.kotlin !== compiler.version || spec.target !== compiler.target)
    throw Error("Incompatible "+name+" for Kotlin "+compiler.version+" / "+compiler.target)
  if (spec.kotlin === nativeVersion && (spec.abi !== nativeAbi || spec.source !== nativeKey))
    throw Error("Incompatible "+name+" standard library. Expected "+nativeAbi+" for this kjs build. Rebuild or update the runtime.")
  if (pkg.peerDependencies?.[name] && pkg.peerDependencies[name] !== version)
    throw Error("Pin the "+name+" peer dependency to "+version)
  function artifact(path, suffix) {
    if (typeof path !== "string" || !path.startsWith("./") || !path.endsWith(suffix))
      throw Error("Invalid "+name+" standard library artifact")
    const file = realpathSync(join(dir,path))
    const rel = relative(dir,file)
    if (rel.startsWith(".."+sep) || isAbsolute(rel)) throw Error("Shared stdlib path escapes the package")
    const hash = suffix === ".klib" ? inspectLibrary(file).sha256 : fileHash(file)
    if (hash !== spec.integrity?.[path]) throw Error("Shared stdlib integrity mismatch for "+path)
    return file
  }
  const klib = artifact(spec.klib,".klib")
  const layout = artifact(spec.layout,".klib")
  const js = artifact(entries?.["."]?.import,".mjs")
  artifact(entries?.["."]?.types,".d.mts")
  const files = compiler.freeCompilerArgs?.includes("-Xir-per-file")
  if (files && !entries?.["./per-file"]) throw Error(name+" lacks the per-file runtime entry. Rebuild or update the standard library.")
  const perFile = files ? artifact(entries["./per-file"],".mjs") : undefined
  return {name, version, klib, layout, js, perFile, manifest, digest:digest(text),
    unitCompletion:spec.unitCompletion===1}
}

// npm may install an identical version at two physical URLs. Even byte
// identical ESM modules then have distinct constructors and singleton state.
export function verifyRuntimeGraph(runtime, packages) {
  if (!runtime) return
  for (const pkg of packages) {
    const manifest=JSON.parse(read(pkg.manifest))
    const pin=manifest.peerDependencies?.[runtime.name]
    if (!pin && !manifest.dependencies?.[runtime.name]) continue
    const dir=locate(dirname(pkg.manifest),runtime.name)
    if (!dir && manifest.peerDependenciesMeta?.[runtime.name]?.optional) continue
    const other=dir && join(dir,"package.json")
    const version=other && JSON.parse(read(other)).version
    if (!other || realpathSync(other)!==realpathSync(runtime.manifest) || (pin && pin!==runtime.version)) {
      throw Error("Shared runtime conflict in "+pkg.name+"@"+pkg.version+": "+
        runtime.name+"@"+runtime.version+" ("+runtime.manifest+") vs "+
        (version ?? "missing")+" ("+(other ?? pkg.manifest)+")"+(pin?" peer "+pin:"")+
        ". Install a single matching runtime and deduplicate the dependency tree.")
    }
  }
}

function declarations(file,content=read(file)) {
  const source = ts.createSourceFile(file,content,ts.ScriptTarget.Latest,true)
  if (source.parseDiagnostics.length) throw Error("Invalid generated ESM: "+file)
  return source.statements
}

// Validate against the actual installed ESM without running package code.
// A successful link with an incompatible ABI would otherwise fail at import.
export function exportedNames(runtime) {
  const names = new Set()
  for (const stmt of declarations(runtime.js)) {
    if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause))
      for (const spec of stmt.exportClause.elements) names.add(spec.name.text)
  }
  return names
}

export function verifyImports(runtime, split, cache = {}) {
  const identity=runtime.js+"#"+fileHash(runtime.js)
  if (identity!==cache.identity) {
    cache.stdlibNames=exportedNames(runtime)
    cache.checkedModules=new Map()
    cache.identity=identity
  }
  const names = cache.stdlibNames
  const verified = cache.checkedModules ??= new Map()
  for (const path of readdirSync(split)) {
    if (!path.endsWith(".mjs") || path === splitStdlib) continue
    const file = join(split,path)
    const content = read(file)
    if (verified.get(path) === content) continue
    for (const stmt of declarations(file, content)) {
      if (stmt.moduleSpecifier?.text !== "./"+splitStdlib) continue
      const bindings = stmt.importClause?.namedBindings ?? stmt.exportClause
      if (!bindings?.elements) continue
      for (const {propertyName,name} of bindings.elements) {
        const requested = (propertyName ?? name).text
        if (!names.has(requested)) throw Error(runtime.name+"@"+runtime.version+" lacks Kotlin/JS symbol "+requested+" used by "+path)
      }
    }
    verified.set(path,content)
  }
}

// Keep the compiler-generated Kotlin ABI. Only replace the dependency edge,
// including imports from auxiliary KLIBs. Bundle the other split modules back
// into a normal library entry, so its users need no private sibling files.
export async function linkSharedStdlib(runtime, split, out, name, sidecars = []) {
  const { rolldown } = await import("rolldown")
  if (name+".mjs" === splitStdlib) throw Error("Module name collides with the Kotlin/JS standard library")
  verifyImports(runtime,split)
  const input = join(split,name+".mjs")
  const bundle = await rolldown({
    input,
    cwd:split,
    experimental:{attachDebugInfo:"none"},
    platform:"neutral",
    external: id => !isAbsolute(id) && !id.startsWith("."),
    plugins:[{
      name:"kjs:shared-stdlib",
      resolveId(id) {
        if (id === "./"+splitStdlib) return {id:runtime.name,external:true}
        if (id.startsWith("./") && sidecars.includes(id.slice(2))) return {id,external:true}
      }
    }]
  })
  mkdirSync(out,{recursive:true})
  try {
    await bundle.write({file:join(out,name+".mjs"),format:"es",codeSplitting:false,sourcemap:existsSync(input+".map")})
  } finally {await bundle.close()}
  const types = name+".d.mts"
  if (existsSync(join(split,types))) writeFileSync(join(out,types),sharedTypes(runtime,read(join(split,types))))
  copyFileSync(join(split,name+".klib"),join(out,name+".klib"))
}

export function sharedTypes(runtime, content, requireLayout=true) {
  if (!requireLayout && !content.includes("__kjsStdlibPairLayout")) return content
  // For an exported Kotlin Pair use the class from the runtime's .d.mts
  // instead of declaring another constructor in every consumer package.
  const nodes = declarations("module.d.mts",content)
  const marker = nodes.filter(s => s.name?.text === "__kjsStdlibPairLayout" && ts.isFunctionDeclaration(s))
  if (marker.length !== 1) throw Error("Missing or conflicting standard library layout declaration")
  const helpers = nodes.filter(s => s === marker[0] ||
    (s.name?.text === "Pair" && (ts.isClassDeclaration(s) || ts.isModuleDeclaration(s))))
  for (const s of helpers.reverse()) content = content.slice(0,s.pos)+content.slice(s.end)
  if (!/\bNullable</.test(content.replace(/^type Nullable<.*$/m, ""))) content = content.replace(/^type Nullable<.*$/m,"")
  if (/\bPair\s*</.test(content)) content = "import type { Pair } from "+JSON.stringify(runtime.name)+"\n"+content.trimStart()
  if (!content.trim()) content = "export {}\n"
  return content
}
