import { createHash } from "node:crypto"
import { readFileSync, realpathSync, statSync } from "node:fs"
import { builtinModules, isBuiltin } from "node:module"
import { join, relative, sep } from "node:path"
import ts from "typescript"
import { packageName } from "../lib/bindings.js"

const roots = new Set(["local","npm","node"])
const identifier = /^[A-Za-z_]\w*$/
const segment = /^@?[\p{L}\p{N}_][\p{L}\p{N}_-]*$/u
export const kotlinName = name => identifier.test(name) ? packageName(name) : "`"+name+"`"

// Read only the Kotlin header. Do not treat text in file annotations, raw
// strings, nested comments or declarations as requests for an npm module.
// K2 still owns import resolution (aliases, ambiguity, stars and visibility).
function header(text) {
  const token = /\s+|\/\/[^\n\r]*|\/\*|"""[\s\S]*?(?:"""|$)|"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`[^`\r\n]*`|[\p{L}\p{N}_]+|./uy
  const parts = []
  let offset = 0, depth = 0
  while (offset < text.length) {
    token.lastIndex = offset
    const match = token.exec(text)
    if (!match) break
    const word = match[0]
    offset = token.lastIndex
    if (/^\s|^\/\//.test(word)) continue
    if (word === "/*") {
      const comment = /\/\*|\*\//g
      comment.lastIndex = offset
      let nested = 1, marker
      while (nested && (marker=comment.exec(text))) nested += marker[0] === "/*" ? 1 : -1
      if (nested) break
      offset = comment.lastIndex
      continue
    }
    if (word === "(" || word === "[") depth++
    if (!depth) {
      if (/^(?:fun|class|object|interface|val|var|typealias|\{)$/.test(word)) break
      parts.push({ word, offset:match.index })
    }
    if (word === ")" || word === "]") depth--
  }
  return parts
}

export function kotlinImports(text, file) {
  const tokens = header(text)
  const result = []
  for (let i=0; i<tokens.length; i++) {
    if (tokens[i].word !== "import" || !roots.has(tokens[i+1]?.word)) continue
    const parts = [tokens[++i].word]
    while (tokens[i+1]?.word === "." && tokens[i+2]) {
      i+=2
      const word = tokens[i].word
      parts.push(word.startsWith("`") ? word.slice(1,-1) : word)
    }
    if (parts.length < 3) continue
    const name = parts.pop()
    const offset = tokens[i].offset
    const lines = text.slice(0,offset).split(/\r\n?|\n/)
    result.push({parts, name, file, line:lines.length, column:lines.at(-1).length+1})
  }
  return result
}

export function importError(site,message) {
  const {file,line,column} = site
  const error = new Error(file+":"+line+":"+column+": error: "+message)
  error.location = {file,line,column,message}
  return error
}

function localSource(p, parts, site) {
  const found = new Set()
  for (const root of p.roots) {
    const stem = join(root,...parts)
    for (const base of [stem,join(stem,"index")]) for (const ext of [".ts",".mts",".js",".mjs"]) {
      const path = base+ext
      if (!statSync(path,{throwIfNoEntry:false})?.isFile()) continue
      if (!realpathSync(path).startsWith(realpathSync(root)+sep)) throw importError(site,"Local import escapes source root: "+path)
      found.add(path)
    }
  }
  if (found.size !== 1) throw importError(site, found.size ?
    "Ambiguous local module "+parts.join(".")+": "+[...found].join(", ") :
    "Cannot find local JS/TS module "+parts.join("/")+" in "+p.roots.join(", "))
  return [...found][0]
}

export function dependencies(manifest) {
  return new Set(["dependencies","devDependencies","optionalDependencies","peerDependencies"]
    .flatMap(key => Object.keys(manifest[key] ?? {})))
}

export function runtimeExport(checker,symbol) {
  if (!identifier.test(symbol.name) || symbol.name==="default") return false
  if (!(symbol.flags & ts.SymbolFlags.Alias)) return !!(symbol.flags & ts.SymbolFlags.Value)
  return !checker.getTypeOnlyAliasDeclaration(symbol) && !!(checker.getAliasedSymbol(symbol).flags & ts.SymbolFlags.Value)
}

function resolveImport(p, parts, site, declared) {
  const [kind,...path] = parts
  const pkg = parts.join(".")
  if (!path.every((s,i)=>segment.test(s) && (!s.startsWith("@") || kind==="npm" && !i && path.length>1))) {
    throw importError(site,"Invalid JS module path: "+pkg)
  }
  // The TS boundary needs a unique, valid namespace even for an escaped
  // Kotlin package, two equal basenames or an existing configured alias.
  const alias = "kjs_"+kind+"_"+createHash("sha256").update(pkg).digest("hex").slice(0,16)
  if (Object.hasOwn(p.npm,alias)) throw importError(site,"Conflicting TypeScript namespace "+alias)
  const entry = {pkg, alias, kotlin:parts.map(kotlinName).join("."), sites:new Map()}
  if (kind === "local") {
    entry.source = localSource(p,path,site)
    if (p.standalone) {
      entry.sidecar = p.module+"."+alias+".api."+(p.tools.compilerOptions.moduleKind==="es"?"mjs":"cjs")
      entry.module = "./"+entry.sidecar
    } else entry.module = "virtual:kjs-api/"+p.name+"/"+alias
  } else if (kind === "node") {
    entry.module = "node:"+path.join("/")
    if (!isBuiltin(entry.module)) throw importError(site,"Unknown Node module "+entry.module)
  } else {
    const id = path.slice(0,path[0].startsWith("@")?2:1).join("/")
    if (!declared.has(id)) throw importError(site,"Declare "+id+" in package.json before importing it in Kotlin")
    if (p.config.dependencies && !p.config.dependencies.includes(id))
      throw importError(site,id+" is excluded by dependencies in Kotlin environment "+p.name)
    entry.module = path.join("/")
  }
  return entry
}

export function discoverImports(p, kotlin, scripts, { additions, idea } = {}) {
  const declared = dependencies(p.manifestData)
  const modules = new Map()
  for (const file of kotlin) {
    // The editor may request additional declarations before saving. Never
    // feed its working copy into KSP or the CLI's on-disk source graph.
    const sites = kotlinImports(readFileSync(file,"utf8"),file)
    if (additions?.has(file)) sites.push(...kotlinImports(additions.get(file),file))
    for (const site of sites) {
      const {parts,name} = site
      const pkg = parts.join(".")
      let entry
      try { entry = modules.get(pkg) ?? resolveImport(p,parts,site,declared) }
      catch (error) {
        if (idea && error.location) continue
        throw error
      }
      if (name !== "*" && (!identifier.test(name) || name==="default")) {
        if (idea) continue
        throw importError(site,"Expected a named JS export from "+pkg+", got "+name)
      }
      entry.sites.set(name,site)
      modules.set(pkg,entry)
    }
  }
  const entries = [...modules.keys()].sort().map(pkg => modules.get(pkg))
  const locals = {}
  const sidecars = p.sidecar ? {[p.sidecar]:p.api} : {}
  for (const entry of entries) {
    if (!entry.sites.has("*")) entry.exports = [...entry.sites.keys()].sort()
    if (entry.source) {
      if (!scripts.includes(entry.source)) scripts.push(entry.source)
      if (!entry.sidecar) locals[entry.module] = entry.source
      else sidecars[entry.sidecar] = entry.source
    }
  }
  const key = JSON.stringify(entries.map(e=>[e.pkg,e.source,e.module,e.exports]))
  return p.imports = { entries, locals, sidecars, key }
}

// Index paths, not every export in node_modules. Only an explicit request
// for a module not yet bound in Kotlin needs another TS lookup.
export function importCatalog(p, scripts, loaded) {
  const paths = new Map()
  const names = new Map()
  function register(parts, id) {
    let pkg = parts[0]
    for (const part of parts.slice(1)) {
      if (!segment.test(part)) return
      if (!names.has(pkg)) names.set(pkg,new Set())
      names.get(pkg).add(kotlinName(part))
      pkg += "."+part
    }
    paths.set(pkg,paths.has(pkg) && paths.get(pkg)!==id ? null : id)
  }
  for (const id of dependencies(p.manifestData)) if (!p.config.dependencies || p.config.dependencies.includes(id))
    register(["npm",...id.split("/")],id)
  if (p.platform.types.includes("node")) for (const id of builtinModules) {
    if (!id.startsWith("_") && !id.includes(":")) register(["node",...id.split("/")],"node:"+id)
  }
  for (const file of scripts) {
    if (!/\.m?[jt]s$/.test(file) || /\.d\.m?ts$/.test(file)) continue
    for (const root of p.roots) if (file.startsWith(root+sep)) {
      const parts = relative(root,file).replace(/\.m?[jt]s$/,"").split(sep)
      register(["local",...parts],file)
      if (parts.length>1 && parts.at(-1)==="index") register(["local",...parts.slice(0,-1)],file)
    }
  }
  return { paths:Object.fromEntries(paths), names:Object.fromEntries([...names].map(([k,v])=>[k,[...v]])), loaded }
}

export function completeImport(context, pkg) {
  const catalog = context.catalog
  if (!catalog || !/^(local|npm|node)(\.|$)/.test(pkg)) return []
  const names = new Set(catalog.names[pkg] ?? [])
  const id = catalog.paths[pkg]
  let exports = catalog.loaded?.[pkg]
  if (id && !exports) {
    const path = join(context.root,"__kjs_completion.ts")
    const options = {maxNodeModuleJsDepth:1,...context.options,noEmit:true}
    const host = ts.createCompilerHost(options)
    const load = host.getSourceFile
    const index = ts.createSourceFile(path,"export * from "+JSON.stringify(id),ts.ScriptTarget.Latest,true)
    host.getSourceFile = (file,...args) => file===path ? index : load(file,...args)
    const program = ts.createProgram([path,...context.roots],options,host)
    const checker = program.getTypeChecker()
    const mod = checker.getSymbolAtLocation(index.statements[0].moduleSpecifier)
    if (mod) exports = checker.getExportsOfModule(mod).filter(s=>runtimeExport(checker,s)).map(s=>s.name)
  }
  for (const name of exports ?? []) names.add(kotlinName(name))
  return [...names].sort()
}
